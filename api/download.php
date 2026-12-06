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

$ch = curl_init($url);
curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_FOLLOWLOCATION => false,
    CURLOPT_TIMEOUT        => 20,
    CURLOPT_MAXFILESIZE    => 25 * 1024 * 1024,
    CURLOPT_PROTOCOLS      => CURLPROTO_HTTPS,
    CURLOPT_USERAGENT      => 'Mozilla/5.0 AlbumArtGetter',
]);
$data = curl_exec($ch);
$code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
$type = curl_getinfo($ch, CURLINFO_CONTENT_TYPE) ?: 'image/jpeg';
curl_close($ch);

if ($data === false || $code >= 400 || strpos($type, 'image/') !== 0) {
    http_response_code(502);
    exit('Could not fetch image');
}

$ext = strpos($type, 'png') !== false ? 'png' : (strpos($type, 'webp') !== false ? 'webp' : 'jpg');
// Same rule as app/native.js: keep letters, symbols and emoji; "/" and "\" become "-",
// ":" becomes " - "; drop characters that aren't allowed in filenames; no leading dots.
$safe = preg_replace('/[\x00-\x1f\x7f]/u', '', $name) ?? '';
$safe = preg_replace('/\s*:\s*/u', ' - ', $safe);
$safe = preg_replace('#[/\\\\]#u', '-', $safe);
$safe = preg_replace('/["*<>?|]/u', '', $safe);
$safe = preg_replace('/\s+/u', ' ', $safe);
$safe = preg_replace('/^[\s.]+|[\s.]+$/u', '', $safe);
$safe = trim(mb_substr($safe, 0, 120));
if (!preg_match('/[\p{L}\p{N}]/u', $safe)) $safe = 'cover';   // nothing but symbols -> "cover"

header('Content-Type: ' . $type);
header('Content-Length: ' . strlen($data));
header("Content-Disposition: attachment; filename=\"cover.$ext\"; filename*=UTF-8''" . rawurlencode("$safe.$ext"));
header('X-Content-Type-Options: nosniff');
echo $data;
