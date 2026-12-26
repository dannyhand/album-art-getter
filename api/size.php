<?php
/**
 * Size probe: reads only the start of each image and pulls the width/height out of the
 * JPEG/PNG/WebP header, so the phone doesn't have to download full 3000px covers just to
 * measure them. 16 KB is nearly always enough; the few that need more are read again up
 * to 128 KB.
 *
 * POST api/size.php   body: {"urls": ["https://...", ...]}  (max 40)
 * Returns {"sizes": {"<url>": [w, h] or null}, "log": [...]}
 */
ini_set('display_errors', '0');   // a PHP warning must never break the JSON
require __DIR__ . '/hosts.php';
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

$in = json_decode(file_get_contents('php://input'), true);
$urls = array_values(array_unique(array_filter((array)($in['urls'] ?? []), 'is_string')));
$urls = array_slice(array_filter($urls, 'imageUrlAllowed'), 0, 40);

$log = [];
$sizes = array_fill_keys($urls, null);
$t0 = microtime(true);
$todo = $urls;
foreach ([16384, 131072] as $bytes) {
    $retry = [];
    foreach (fetchStarts($todo, $bytes) as $url => [$code, $data]) {
        $good = $code === 200 || $code === 206;
        $sizes[$url] = $good ? imageSize($data) : null;
        if ($sizes[$url]) continue;
        if ($good && strlen($data) >= $bytes && $bytes < 131072) $retry[] = $url;   // cut off: read more
        else $log[] = "no size: HTTP $code, " . strlen($data) . " bytes read: $url";
    }
    if (!$retry) break;
    $todo = $retry;
}
$ok = count(array_filter($sizes));
array_unshift($log, sprintf('size probe: %d/%d measured in %dms', $ok, count($urls), (microtime(true) - $t0) * 1000));

echo json_encode(['sizes' => (object)$sizes, 'log' => $log], JSON_UNESCAPED_SLASHES);

// Downloads the first $bytes of every URL at the same time.
// Returns [url => [HTTP status, data]].
function fetchStarts($urls, $bytes) {
    $mh = curl_multi_init();
    $handles = [];
    $buffers = [];
    foreach ($urls as $url) {
        $ch = curl_init($url);
        $buffers[$url] = '';
        curl_setopt_array($ch, [
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_TIMEOUT        => 10,
            CURLOPT_PROTOCOLS      => CURLPROTO_HTTPS,
            CURLOPT_USERAGENT      => 'Mozilla/5.0 AlbumArtGetter',
            CURLOPT_RANGE          => '0-' . ($bytes - 1),
            CURLOPT_PIPEWAIT       => true,   // share one connection per host (HTTP/2)
            // stop reading once we have enough, even if the server ignores Range
            CURLOPT_WRITEFUNCTION  => function ($ch, $chunk) use (&$buffers, $url, $bytes) {
                $buffers[$url] .= $chunk;
                return strlen($buffers[$url]) >= $bytes ? -1 : strlen($chunk);
            },
        ]);
        curl_multi_add_handle($mh, $ch);
        $handles[$url] = $ch;
    }
    do {
        $status = curl_multi_exec($mh, $running);
        if ($running) curl_multi_select($mh, 1.0);
    } while ($running && $status === CURLM_OK);

    $out = [];
    foreach ($handles as $url => $ch) {
        $out[$url] = [curl_getinfo($ch, CURLINFO_HTTP_CODE), $buffers[$url]];
        curl_multi_remove_handle($mh, $ch);
    }
    curl_multi_close($mh);
    return $out;
}

/* Width/height from the start of a JPEG, PNG, or WebP file. */
function imageSize($b) {
    $n = strlen($b);
    if ($n < 24) return null;
    // PNG: IHDR right after the signature
    if (substr($b, 0, 8) === "\x89PNG\r\n\x1a\n") {
        $u = unpack('Nw/Nh', substr($b, 16, 8));
        return [$u['w'], $u['h']];
    }
    // WebP
    if (substr($b, 0, 4) === 'RIFF' && substr($b, 8, 4) === 'WEBP') {
        $chunk = substr($b, 12, 4);
        if ($chunk === 'VP8X' && $n >= 30) {
            $w = 1 + (ord($b[24]) | ord($b[25]) << 8 | ord($b[26]) << 16);
            $h = 1 + (ord($b[27]) | ord($b[28]) << 8 | ord($b[29]) << 16);
            return [$w, $h];
        }
        if ($chunk === 'VP8 ' && $n >= 30) {
            $u = unpack('vw/vh', substr($b, 26, 4));
            return [$u['w'] & 0x3fff, $u['h'] & 0x3fff];
        }
        if ($chunk === 'VP8L' && $n >= 25) {
            $v = unpack('V', substr($b, 21, 4))[1];
            return [($v & 0x3fff) + 1, (($v >> 14) & 0x3fff) + 1];
        }
        return null;
    }
    // JPEG: walk segments until a Start Of Frame marker
    if (ord($b[0]) !== 0xFF || ord($b[1]) !== 0xD8) return null;
    $p = 2;
    while ($p + 9 < $n) {
        if (ord($b[$p]) !== 0xFF) { $p++; continue; }
        $m = ord($b[$p + 1]);
        if ($m === 0xFF) { $p++; continue; }
        if ($m === 0xD8 || $m === 0x01 || ($m >= 0xD0 && $m <= 0xD7)) { $p += 2; continue; }
        $len = (ord($b[$p + 2]) << 8) | ord($b[$p + 3]);
        if ($m >= 0xC0 && $m <= 0xCF && $m !== 0xC4 && $m !== 0xC8 && $m !== 0xCC) {
            $h = (ord($b[$p + 5]) << 8) | ord($b[$p + 6]);
            $w = (ord($b[$p + 7]) << 8) | ord($b[$p + 8]);
            return [$w, $h];
        }
        $p += 2 + $len;
    }
    return null;
}
