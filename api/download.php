<?php
/**
 * Image download proxy - lets the browser save cross-origin images with a filename.
 * Only allows known album-art CDNs so it can't be used as an open proxy.
 *
 * GET api/download.php?url=<image url>&name=<filename without extension>
 */

ini_set('display_errors', '0');   // never let a PHP warning leak into the response

$url  = is_string($_GET['url'] ?? null) ? $_GET['url'] : '';
$name = is_string($_GET['name'] ?? null) ? $_GET['name'] : 'cover';

require __DIR__ . '/hosts.php';
$ok = imageUrlAllowed($url);
if (!$ok) { http_response_code(400); exit('Host not allowed'); }

const MAX_BYTES = 25 * 1024 * 1024;

// The image is passed on as it arrives instead of being held in memory first, so the download
// starts right away. Headers are sent with the first piece, once it's known to be an image.
$sent = 0;
$ch = curl_init($url);
curl_setopt_array($ch, [
    CURLOPT_FOLLOWLOCATION => false,
    CURLOPT_CONNECTTIMEOUT => 10,
    CURLOPT_LOW_SPEED_LIMIT => 1,    // give up if nothing arrives for 20 seconds; a phone on
    CURLOPT_LOW_SPEED_TIME => 20,    // a slow connection can take as long as it needs
    CURLOPT_PROTOCOLS      => CURLPROTO_HTTPS,
    CURLOPT_USERAGENT      => 'Mozilla/5.0 AlbumArtGetter',
    CURLOPT_WRITEFUNCTION  => function ($ch, $chunk) use ($name, &$sent) {
        if ($sent === 0) {
            $type = (string)curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
            $length = (int)curl_getinfo($ch, CURLINFO_CONTENT_LENGTH_DOWNLOAD);
            if (curl_getinfo($ch, CURLINFO_HTTP_CODE) !== 200 || strpos($type, 'image/') !== 0 || $length > MAX_BYTES) return -1;
            sendHeaders($type, $length, $name);
        }
        $sent += strlen($chunk);
        if ($sent > MAX_BYTES) return -1;
        echo $chunk;
        flush();
        return strlen($chunk);
    },
]);
curl_exec($ch);
if ($sent === 0) {
    http_response_code(502);
    exit('Could not fetch image');
}

// Sends the headers that make the browser save the image as "<name>.<ext>".
function sendHeaders($type, $length, $name) {
    $ext = strpos($type, 'png') !== false ? 'png' : (strpos($type, 'webp') !== false ? 'webp' : 'jpg');
    header('Content-Type: ' . $type);
    if ($length > 0) header('Content-Length: ' . $length);
    header("Content-Disposition: attachment; filename=\"cover.$ext\"; filename*=UTF-8''" . rawurlencode(safeName($name) . ".$ext"));
    header('X-Content-Type-Options: nosniff');
}

// Turns "Artist - Album" into a safe filename. Same rule as app/native.js: keep letters,
// symbols and emoji; "/" and "\" become "-", ":" becomes " - "; drop characters that aren't
// allowed in filenames; no leading dots; nothing but symbols -> "cover".
function safeName($name) {
    $s = preg_replace('/[\x00-\x1f\x7f]/u', '', $name) ?? '';
    $s = preg_replace('/\s*:\s*/u', ' - ', $s);
    $s = preg_replace('#[/\\\\]#u', '-', $s);
    $s = preg_replace('/["*<>?|]/u', '', $s);
    $s = preg_replace('/\s+/u', ' ', $s);
    $s = preg_replace('/^[\s.]+|[\s.]+$/u', '', $s);
    $s = trim(mb_substr($s, 0, 120));
    return preg_match('/[\p{L}\p{N}]/u', $s) ? $s : 'cover';
}
