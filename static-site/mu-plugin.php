<?php
/**
 * Plugin Name: Static export
 * Description: Prepares WordPress for the static export. Only used in the local export environment.
 */

// Old plugins are not installed here. Only the ones named in EXPORT_PLUGINS are used, e.g. "jetpack/jetpack.php".
add_filter('option_active_plugins', function () {
    return array_filter(explode(',', (string) getenv('EXPORT_PLUGINS')));
});

// Gallery images link to their attachment pages, which newer WordPress versions switch off by default
add_filter('pre_option_wp_attachment_pages_enabled', function () { return '1'; });

// Nobody can comment on a static site. Existing comments are still shown.
add_filter('comments_open', '__return_false');
add_filter('pings_open', '__return_false');
add_filter('comment_reply_link', '__return_empty_string');

// No links to things that do not exist on a static site
add_action('init', function () {
    foreach (array('feed_links' => 2, 'feed_links_extra' => 3, 'rsd_link' => 10, 'wlwmanifest_link' => 10,
        'rest_output_link_wp_head' => 10, 'wp_oembed_add_discovery_links' => 10, 'wp_shortlink_wp_head' => 10,
        'wp_generator' => 10, 'print_emoji_detection_script' => 7) as $function => $priority) {
        remove_action('wp_head', $function, $priority);
    }
    remove_action('wp_print_styles', 'print_emoji_styles');
});
add_filter('wp_speculation_rules_configuration', '__return_null');
add_filter('show_admin_bar', '__return_false');
add_filter('automatic_updater_disabled', '__return_true');
