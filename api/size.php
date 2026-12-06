<?php
/**
 * Size probe: reads only the first part of each image (up to 128 KB) and pulls the
 * width/height out of the JPEG/PNG/WebP header, so the phone doesn't have to
 * download full 3000px covers just to measure them.
 *
 * POST api/size.php   body: {"urls": ["https://...", ...]}  (max 40)
 * Returns {"sizes": {"<url>": [w, h] or null}, "log": [...]}
 */
ini_set('display_errors', '0');   // a PHP warning must never break the JSON
require __DIR__ . '/hosts.php';
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

const PROBE_BYTES = 131072;

$in = json_decode(file_get_contents('php://input'), true);
$urls = array_values(array_unique(array_filter((array)($in['urls'] ?? []), 'is_string')));
$urls = array_slice(array_filter($urls, 'imageUrlAllowed'), 0, 40);

$log = [];
$t0 = microtime(true);
$mh = curl_multi_init();
$handles = [];
$buffers = [];
foreach ($urls as $i => $url) {
    $ch = curl_init($url);
    $buffers[$i] = '';
    curl_setopt_array($ch, [
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_TIMEOUT        => 10,
        CURLOPT_PROTOCOLS      => CURLPROTO_HTTPS,
        CURLOPT_USERAGENT      => 'Mozilla/5.0 AlbumArtGetter',
        CURLOPT_HTTPHEADER     => ['Range: bytes=0-' . (PROBE_BYTES - 1)],
        // stop reading once we have enough, even if the server ignores Range
        CURLOPT_WRITEFUNCTION  => function ($ch, $chunk) use (&$buffers, $i) {
            $buffers[$i] .= $chunk;
            return strlen($buffers[$i]) >= PROBE_BYTES ? -1 : strlen($chunk);
        },
    ]);
    curl_multi_add_handle($mh, $ch);
    $handles[$i] = $ch;
}
do {
    $status = curl_multi_exec($mh, $running);
    if ($running) curl_multi_select($mh, 1.0);
} while ($running && $status === CURLM_OK);

$sizes = [];
$ok = 0;
foreach ($handles as $i => $ch) {
    $url = $urls[$i];
    $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $dim = ($code === 200 || $code === 206) ? imageSize($buffers[$i]) : null;
    $sizes[$url] = $dim;
    if ($dim) $ok++;
    else $log[] = "no size: HTTP $code, " . strlen($buffers[$i]) . " bytes read: $url";
    curl_multi_remove_handle($mh, $ch);
    curl_close($ch);
}
curl_multi_close($mh);
array_unshift($log, sprintf('size probe: %d/%d measured in %dms', $ok, count($urls), (microtime(true) - $t0) * 1000));

echo json_encode(['sizes' => (object)$sizes, 'log' => $log], JSON_UNESCAPED_SLASHES);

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
