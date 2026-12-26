<?php
/**
 * Album Art Getter - search back end
 *
 * GET api/search.php?source=apple|deezer|spotify|ytmusic|amazon
 *                   &mode=album|song|artist
 *                   &q=<title or artist>&artist=<optional artist>
 *
 * Returns JSON: { source, results: [ {title, artist, album, thumb, full, size, link} ], error? }
 *   size = claimed max edge in px if the source says so, otherwise null
 *          (the browser measures the real size anyway).
 */

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

define('YTM_UA', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36');

// Debug log: every outgoing request and notes, returned with the JSON so the page can show it.
$LOG = [];
// Adds a line to the debug log.
function logLine($msg) { global $LOG; $LOG[] = $msg; }

$configFile = __DIR__ . '/config.php';
$CONFIG = file_exists($configFile) ? require $configFile : [];

ini_set('display_errors', '0');   // a PHP warning must never break the JSON
// Reads a URL parameter as text; anything else (like ?q[]=x) becomes the default.
function param($k, $default = '') { $v = $_GET[$k] ?? $default; return is_string($v) ? $v : $default; }
$source = param('source');
$mode   = param('mode', 'album');
$q      = trim(param('q'));
$artist = trim(param('artist'));
$limit  = 12;

if (!in_array($mode, ['album', 'song', 'artist'], true)) $mode = 'album';
if ($q === '' && $artist === '') out($source, [], 'Empty search');
if (mb_strlen($q) > 200 || mb_strlen($artist) > 200) out($source, [], 'Search too long');

// In artist mode the main box is the artist name
if ($mode === 'artist') { $artist = $q !== '' ? $q : $artist; $q = ''; }

try {
    switch ($source) {
        case 'apple':   $r = apple($mode, $q, $artist, $limit); break;
        case 'deezer':  $r = deezer($mode, $q, $artist, $limit); break;
        // Spotify disabled: Development Mode apps need the owner to have Premium. Uncomment to re-enable
        // (and the checkbox in index.html). The spotify() functions below are left in place.
        // case 'spotify': $r = spotify($mode, $q, $artist, $limit, $CONFIG); break;
        case 'ytmusic': $r = ytmusic($mode, $q, $artist, $limit); break;
        case 'amazon':  $r = amazon($mode, $q, $artist, $limit); break;
        default: out($source, [], 'Unknown source');
    }
    logLine('results: ' . count($r));
    out($source, $r);
} catch (Throwable $e) {
    logLine('ERROR: ' . $e->getMessage() . ' (' . basename($e->getFile()) . ':' . $e->getLine() . ')');
    out($source, [], $e->getMessage());
}

/* ---------------- helpers ---------------- */

// Sends the JSON response, including the debug log, and stops.
function out($source, $results, $error = null) {
    global $LOG, $mode, $q, $artist;
    $o = ['source' => $source, 'results' => array_values($results)];
    if ($error) $o['error'] = $error;
    array_unshift($LOG, "search: source=$source mode=$mode q=\"$q\" artist=\"$artist\" php=" . PHP_VERSION);
    $o['log'] = $LOG;
    echo json_encode($o, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

// Short, single-line preview of a response body for the log
function preview($body, $len = 400) {
    $s = preg_replace('#<(style|script)\b[^>]*>.*?</\1>#is', ' ', (string)$body);
    $s = preg_replace('/\s+/', ' ', strip_tags($s));
    return mb_substr(trim($s), 0, $len);
}

// Makes a request, writes it to the log and returns the body. $opts: headers, ua (user
// agent), post (body; makes it a POST), secret_response (keep an error body out of the
// log). Throws if the request fails or the status is 400 or higher.
function http($url, $opts = []) {
    $ch = curl_init($url);
    $headers = $opts['headers'] ?? [];
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS      => 3,
        CURLOPT_TIMEOUT        => 12,
        CURLOPT_ENCODING       => '',
        CURLOPT_USERAGENT      => $opts['ua'] ?? 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
        CURLOPT_HTTPHEADER     => $headers,
    ]);
    if (isset($opts['post'])) {
        curl_setopt($ch, CURLOPT_POST, true);
        curl_setopt($ch, CURLOPT_POSTFIELDS, $opts['post']);
    }
    $t0 = microtime(true);
    $body = curl_exec($ch);
    $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err  = curl_error($ch);
    curl_close($ch);
    $ms = round((microtime(true) - $t0) * 1000);
    $method = isset($opts['post']) ? 'POST' : 'GET';
    $bytes = $body === false ? 0 : strlen($body);
    // log the URL without query secrets (none of ours carry secrets in the URL)
    logLine("$method $url -> " . ($body === false ? "FAILED ($err)" : "HTTP $code, $bytes bytes, {$ms}ms"));
    if ($body === false) throw new Exception("Request failed: $err");
    if ($code >= 400) {
        if (empty($opts['secret_response'])) logLine('  body: ' . preview($body));
        throw new Exception("HTTP $code from " . parse_url($url, PHP_URL_HOST));
    }
    return $body;
}

// Same as http(), but returns the decoded JSON.
function getJson($url, $opts = []) {
    $j = json_decode(http($url, $opts), true);
    if (!is_array($j)) throw new Exception('Bad JSON from ' . parse_url($url, PHP_URL_HOST));
    return $j;
}

// One search result, in the format app.js expects. $size is the largest edge the source
// claims, or null; $link is the album's web page.
function item($title, $artist, $album, $thumb, $full, $size = null, $link = null) {
    return compact('title', 'artist', 'album', 'thumb', 'full', 'size', 'link');
}

// Joins the search words that aren't empty with spaces.
function joinTerms(...$parts) {
    return trim(implode(' ', array_filter($parts, fn($p) => $p !== '')));
}

/* ---------------- Apple Music / iTunes ---------------- */
// Free, no key. artworkUrl100 ends in /100x100bb.jpg - swap the size.
// mzstatic serves up to the original upload size (often 1400-3000px).
function apple($mode, $q, $artist, $limit) {
    $params = ['media' => 'music', 'limit' => $limit, 'country' => 'US'];
    if ($mode === 'song') {
        $params['entity'] = 'song';
        $params['term'] = joinTerms($q, $artist);
    } elseif ($mode === 'artist') {
        $params['entity'] = 'album';
        $params['attribute'] = 'artistTerm';
        $params['term'] = $artist;
        $params['limit'] = 25;
    } else {
        $params['entity'] = 'album';
        $params['term'] = joinTerms($q, $artist);
    }
    $j = getJson('https://itunes.apple.com/search?' . http_build_query($params));
    $out = [];
    foreach ($j['results'] ?? [] as $r) {
        if (empty($r['artworkUrl100'])) continue;
        $base = $r['artworkUrl100'];
        $out[] = item(
            $mode === 'song' ? ($r['trackName'] ?? '') : ($r['collectionName'] ?? ''),
            $r['artistName'] ?? '',
            $r['collectionName'] ?? '',
            preg_replace('#/\d+x\d+bb\.(jpg|png)$#', '/600x600bb.jpg', $base),
            preg_replace('#/\d+x\d+bb\.(jpg|png)$#', '/3000x3000bb.jpg', $base),
            null,
            $r['collectionViewUrl'] ?? ($r['trackViewUrl'] ?? null)
        );
    }
    return $out;
}

/* ---------------- Deezer (bonus) ---------------- */
// Free, no key. cover_xl is 1000x1000.
function deezer($mode, $q, $artist, $limit) {
    if ($mode === 'song') {
        $query = $artist !== '' ? "track:\"$q\" artist:\"$artist\"" : $q;
        $j = getJson('https://api.deezer.com/search/track?' . http_build_query(['q' => $query, 'limit' => $limit]));
        $out = [];
        foreach ($j['data'] ?? [] as $r) {
            $al = $r['album'] ?? [];
            if (empty($al['cover_xl'])) continue;
            $out[] = item($r['title'] ?? '', $r['artist']['name'] ?? '', $al['title'] ?? '',
                $al['cover_big'] ?? $al['cover_xl'], $al['cover_xl'], 1000, $r['link'] ?? null);
        }
        return $out;
    }
    if ($mode === 'artist') {
        $a = getJson('https://api.deezer.com/search/artist?' . http_build_query(['q' => $artist, 'limit' => 1]));
        $first = $a['data'][0] ?? null;
        if (!$first) return [];
        $j = getJson('https://api.deezer.com/artist/' . intval($first['id']) . '/albums?limit=25');
        $artistName = $first['name'] ?? $artist;
    } else {
        $query = $artist !== '' ? "album:\"$q\" artist:\"$artist\"" : $q;
        $j = getJson('https://api.deezer.com/search/album?' . http_build_query(['q' => $query, 'limit' => $limit]));
        $artistName = null;
    }
    $out = [];
    foreach ($j['data'] ?? [] as $r) {
        if (empty($r['cover_xl'])) continue;
        $out[] = item($r['title'] ?? '', $artistName ?? ($r['artist']['name'] ?? ''), $r['title'] ?? '',
            $r['cover_big'] ?? $r['cover_xl'], $r['cover_xl'], 1000, $r['link'] ?? null);
    }
    return $out;
}

/* ---------------- Spotify ---------------- */
// Needs a Client ID/Secret (Client Credentials flow) in api/config.php.
// Images are 640x640 max.
// Gets an access token with the keys from config.php. It's kept in the system's temp
// folder until it expires.
function spotifyToken($cfg) {
    $id = $cfg['spotify_client_id'] ?? '';
    $secret = $cfg['spotify_client_secret'] ?? '';
    if ($id === '' || $secret === '') throw new Exception('Spotify not configured (add keys to api/config.php)');
    $cache = sys_get_temp_dir() . '/albumart_spotify_token.json';
    if (is_file($cache)) {
        $c = json_decode(@file_get_contents($cache), true);
        if (!empty($c['token']) && ($c['expires'] ?? 0) > time() + 60) {
            logLine('spotify: using cached token, expires in ' . ($c['expires'] - time()) . 's');
            return $c['token'];
        }
    }
    logLine('spotify: requesting new token for client id ' . substr($id, 0, 6) . '...');
    $j = json_decode(http('https://accounts.spotify.com/api/token', [
        'post' => 'grant_type=client_credentials',
        'secret_response' => false,
        'headers' => [
            'Authorization: Basic ' . base64_encode("$id:$secret"),
            'Content-Type: application/x-www-form-urlencoded',
        ],
    ]), true);
    if (empty($j['access_token'])) throw new Exception('Spotify auth failed');
    @file_put_contents($cache, json_encode(['token' => $j['access_token'], 'expires' => time() + ($j['expires_in'] ?? 3600)]), LOCK_EX);
    @chmod($cache, 0600);
    return $j['access_token'];
}

// Searches Spotify's Web API and returns the largest image of each album.
function spotify($mode, $q, $artist, $limit, $cfg) {
    $token = spotifyToken($cfg);
    if ($mode === 'song') {
        $type = 'track';
        $query = $artist !== '' ? "track:$q artist:$artist" : $q;
    } elseif ($mode === 'artist') {
        $type = 'album';
        $query = "artist:$artist";
    } else {
        $type = 'album';
        $query = $artist !== '' ? "album:$q artist:$artist" : $q;
    }
    $lim = min($mode === 'artist' ? 20 : $limit, 10); // Spotify dev-mode apps cap search at 10
    try {
        $j = getJson('https://api.spotify.com/v1/search?' . http_build_query([
            'q' => $query, 'type' => $type, 'limit' => $lim, 'market' => 'US',
        ]), ['headers' => ["Authorization: Bearer $token"]]);
    } catch (Exception $e) {
        if (strpos($e->getMessage(), 'HTTP 403') === 0) {
            logLine('spotify: 403 usually means the app owner account has no active Premium (required for Development Mode apps since Feb/Mar 2026), or the app was not created with "Web API" checked.');
        }
        throw $e;
    }
    $items = $j[$type . 's']['items'] ?? [];
    $out = [];
    foreach ($items as $r) {
        $al = $type === 'track' ? ($r['album'] ?? []) : $r;
        $imgs = $al['images'] ?? [];
        if (!$imgs) continue;
        usort($imgs, fn($a, $b) => ($b['width'] ?? 0) <=> ($a['width'] ?? 0));
        $artists = implode(', ', array_map(fn($a) => $a['name'] ?? '', $r['artists'] ?? []));
        $out[] = item($r['name'] ?? '', $artists, $al['name'] ?? '',
            $imgs[0]['url'], $imgs[0]['url'], $imgs[0]['width'] ?? null,
            $r['external_urls']['spotify'] ?? null);
    }
    return $out;
}

/* ---------------- YouTube Music ---------------- */
// No official API: uses the same internal endpoint the music.youtube.com site uses.
// Thumbnails are lh3.googleusercontent.com URLs ending in =w120-h120-...; we ask for 1200.
function ytmusic($mode, $q, $artist, $limit) {
    $params = $mode === 'song'
        ? 'EgWKAQIIAWoMEA4QChADEAQQCRAF'   // filter: songs
        : 'EgWKAQIYAWoMEA4QChADEAQQCRAF';  // filter: albums
    $query = $mode === 'artist' ? $artist : joinTerms($q, $artist);

    // 1) filtered search (albums or songs). 2) if that's empty, plain search
    //    and keep only album / song rows.
    $rows = ytmSearchRows($query, $params);
    logLine('ytmusic: filtered search rows: ' . count($rows));
    $filtered = true;
    if (!$rows) {
        $rows = ytmSearchRows($query, null);
        $filtered = false;
        $types = [];
        foreach ($rows as $r) {
            $pt = $r['navigationEndpoint']['browseEndpoint']['browseEndpointContextSupportedConfigs']['browseEndpointContextMusicConfig']['pageType'] ?? null;
            if (!$pt && preg_match('/MUSIC_VIDEO_TYPE_\w+/', json_encode($r), $m)) $pt = $m[0];
            $types[] = $pt ?: '?';
        }
        logLine('ytmusic: fallback plain search rows: ' . count($rows) . ' [' . implode(', ', array_count_values_str($types)) . ']');
    }

    $out = [];
    $seen = [];
    foreach ($rows as $r) {
        if (!$filtered) {
            $page = $r['navigationEndpoint']['browseEndpoint']['browseEndpointContextSupportedConfigs']['browseEndpointContextMusicConfig']['pageType'] ?? '';
            $isAlbum = $page === 'MUSIC_PAGE_TYPE_ALBUM';
            $isSong = strpos(json_encode($r['overlay'] ?? $r), 'MUSIC_VIDEO_TYPE_ATV') !== false;
            if ($mode === 'song' ? !($isSong || $isAlbum) : !$isAlbum) continue;
        }
        $thumbs = $r['thumbnail']['musicThumbnailRenderer']['thumbnail']['thumbnails'] ?? [];
        if (!$thumbs) continue;
        $url = end($thumbs)['url'] ?? '';
        if (strpos($url, 'googleusercontent.com') === false) continue; // skip 16:9 video thumbs
        $base = preg_replace('/=[^=\/]*$/', '', $url);
        if (isset($seen[$base])) continue;
        $seen[$base] = 1;

        $cols = $r['flexColumns'] ?? [];
        $title = runsText($cols[0]['musicResponsiveListItemFlexColumnRenderer']['text']['runs'] ?? []);
        $sub = $cols[1]['musicResponsiveListItemFlexColumnRenderer']['text']['runs'] ?? [];
        $subText = runsText($sub);
        // subtitle looks like "Album • Artist • 2019" or "Artist • Album • 3:45"
        $parts = array_map('trim', explode('•', $subText));
        if ($mode === 'song') { $art = $parts[0] ?? ''; $alb = $parts[1] ?? ''; }
        else { $art = $parts[1] ?? ($parts[0] ?? ''); $alb = $title; }

        $browse = $r['navigationEndpoint']['browseEndpoint']['browseId'] ?? null;
        $vid = $r['playlistItemData']['videoId'] ?? null;
        $link = $browse ? "https://music.youtube.com/browse/$browse" : ($vid ? "https://music.youtube.com/watch?v=$vid" : null);

        $out[] = item($title, $art, $alb, "$base=w544-h544-l90-rj", "$base=w1200-h1200-l90-rj", null, $link);
        if (count($out) >= ($mode === 'artist' ? 25 : $limit)) break;
    }
    return $out;
}

// Visitor ID from the YTM home page (what ytmusicapi does when not logged in). Cached 1 day.
function ytmVisitorId() {
    $cache = sys_get_temp_dir() . '/albumart_ytm_visitor.txt';
    if (is_file($cache) && filemtime($cache) > time() - 86400) {
        logLine('ytmusic: using cached visitor id');
        return trim(file_get_contents($cache));
    }
    try {
        $html = http('https://music.youtube.com/', ['ua' => YTM_UA, 'headers' => ['Accept-Language: en-US,en;q=0.9']]);
        if (preg_match('/"VISITOR_DATA":"([^"]+)"/', $html, $m)) {
            @file_put_contents($cache, $m[1], LOCK_EX);
            logLine('ytmusic: got new visitor id');
            return $m[1];
        }
        logLine('ytmusic: no VISITOR_DATA on home page; page starts: ' . preview($html, 200));
    } catch (Throwable $e) {
        logLine('ytmusic: visitor id fetch failed: ' . $e->getMessage());
    }
    return '';
}

// Runs one YouTube Music search and returns its result rows. $params is YouTube's code for
// a filter (albums or songs), or null for an unfiltered search.
function ytmSearchRows($query, $params) {
    $payload = [
        'context' => ['client' => [
            'clientName' => 'WEB_REMIX',
            'clientVersion' => '1.' . gmdate('Ymd') . '.01.00',
            'hl' => 'en', 'gl' => 'US',
        ], 'user' => new stdClass()],
        'query' => $query,
    ];
    if ($params) $payload['params'] = $params;
    $headers = [
        'Content-Type: application/json',
        'Origin: https://music.youtube.com',
        'Referer: https://music.youtube.com/',
        'X-YouTube-Client-Name: 67',
        'X-YouTube-Client-Version: ' . $payload['context']['client']['clientVersion'],
    ];
    $vid = ytmVisitorId();
    if ($vid !== '') $headers[] = "X-Goog-Visitor-Id: $vid";
    $j = json_decode(http('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', [
        'post' => json_encode($payload), 'ua' => YTM_UA, 'headers' => $headers,
    ]), true);
    if (!is_array($j)) throw new Exception('YouTube Music returned no data');
    $rows = [];
    findKey($j, 'musicResponsiveListItemRenderer', $rows);
    if (!$rows) {
        $msgs = [];
        findKey($j, 'messageRenderer', $msgs);
        foreach ($msgs as $m) logLine('ytmusic: page message: ' . runsText($m['text']['runs'] ?? []));
        if (!$msgs) logLine('ytmusic: response starts: ' . mb_substr(json_encode($j), 0, 300));
    }
    return $rows;
}

// Counts repeated values for the log: ['a', 'a', 'b'] -> ['a x2', 'b x1'].
function array_count_values_str($list) {
    $out = [];
    foreach (array_count_values($list) as $k => $n) $out[] = "$k x$n";
    return $out;
}

// Collects every array stored under $key, at any depth inside $node, into $found.
function findKey($node, $key, &$found) {
    if (!is_array($node)) return;
    foreach ($node as $k => $v) {
        if ($k === $key && is_array($v)) $found[] = $v;
        elseif (is_array($v)) findKey($v, $key, $found);
    }
}

// Joins YouTube's list of text pieces ([{text}, ...]) into one string.
function runsText($runs) {
    return trim(implode('', array_map(fn($r) => $r['text'] ?? '', $runs)));
}

/* ---------------- Amazon (experimental) ---------------- */
// Scrapes the search page. Amazon often serves a captcha to server IPs,
// so this can fail - it reports an error instead of breaking the app.
// Image URLs like .../I/81AbC._AC_UY218_.jpg -> remove the ._xxx_ part for the original.
function amazon($mode, $q, $artist, $limit) {
    $query = $mode === 'artist' ? "$artist album" : joinTerms($q, $artist);
    $html = http('https://www.amazon.com/s?' . http_build_query(['k' => $query, 'i' => 'popular']), [
        'ua' => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
        'headers' => ['Accept-Language: en-US,en;q=0.9', 'Accept: text/html'],
    ]);
    logLine('amazon: page title: ' . (preg_match('#<title>(.*?)</title>#is', $html, $tm) ? preview($tm[1], 120) : '(none)'));
    if (stripos($html, 'captcha') !== false && stripos($html, 's-image') === false) {
        throw new Exception('Amazon blocked the request (captcha)');
    }
    preg_match_all('#<img[^>]+class="s-image"[^>]*>#i', $html, $m);
    $out = [];
    $seen = [];
    foreach ($m[0] as $tag) {
        if (!preg_match('#src="([^"]+)"#', $tag, $s)) continue;
        $src = html_entity_decode($s[1]);
        preg_match('#alt="([^"]*)"#', $tag, $a);
        $alt = html_entity_decode($a[1] ?? '', ENT_QUOTES);
        $orig = preg_replace('#\._[^/]*_(\.(jpg|png))$#i', '$1', $src);
        if (isset($seen[$orig])) continue;
        $seen[$orig] = 1;
        $thumb = preg_replace('#(\.(jpg|png))$#i', '._SL600_$1', $orig);
        $out[] = item($alt, '', '', $thumb, $orig, null, null);
        if (count($out) >= $limit) break;
    }
    if (!$out) throw new Exception('No results (Amazon may have changed its page)');
    return $out;
}
