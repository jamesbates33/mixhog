<?php
// A project's page data: settings + track list.
// jambi.co.uk (album site): always the featured project, logged in or not.
// the app (mixhog.app): members get their own project (?project=, else the one they used last), or
// someone else's published one read-only; visitors get a published project by ?project=.
require __DIR__ . '/_bootstrap.php';
require_method('GET');

// the album site is for browsers; the plugin always gets its own account's project
$album = site_kind() === 'album' && !plugin_token_ok();
$user = $album ? null : acting_user();
if ($album) {
    // the album site only ever plays its featured project (?project= is ignored)
    $featured = (int)get_setting('featured_project', '0');
    $project = $featured > 0 ? project_by_id($featured) : null;
} else {
    $project = resolve_project($user);
}
$owner = $user !== null && $project !== null && (int)$project['owner_id'] === (int)$user['id'];
json_out([
    'settings' => project_settings($project),
    'tracks'   => $project ? project_tracks((int)$project['id'], $owner) : [],
    'owner'    => $owner,
    'projects' => $user ? projects_list((int)$user['id']) : null,
    'site'     => site_kind(),
]);
