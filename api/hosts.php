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
    if (!is_string($url) || strlen($url) > 2048) return false;
    // No userinfo, backslashes, spaces or control characters: these are where URL
    // parsers can disagree about which host is meant.
    if (preg_match('/[@\\\\\s\x00-\x1f]/', $url)) return false;
    $p = parse_url($url);
    if ($p === false || isset($p['user']) || isset($p['pass']) || isset($p['port'])) return false;
    $host = strtolower($p['host'] ?? '');
    if (($p['scheme'] ?? '') !== 'https' || $host === '') return false;
    foreach ($allowed as $re) if (preg_match($re, $host)) return true;
    return false;
}
