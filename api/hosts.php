<?php
// Image hosts the server is allowed to fetch from (download proxy + size probe).
function imageUrlAllowed($url) {
    static $allowed = [
        '/(^|\.)mzstatic\.com$/',          // Apple
        '/(^|\.)scdn\.co$/',               // Spotify
        '/(^|\.)googleusercontent\.com$/', // YouTube Music
        '/(^|\.)ytimg\.com$/',
        '/(^|\.)media-amazon\.com$/',      // Amazon
        '/(^|\.)ssl-images-amazon\.com$/',
        '/(^|\.)dzcdn\.net$/',             // Deezer
    ];
    $p = parse_url((string)$url);
    $host = strtolower($p['host'] ?? '');
    if (($p['scheme'] ?? '') !== 'https' || $host === '') return false;
    foreach ($allowed as $re) if (preg_match($re, $host)) return true;
    return false;
}
