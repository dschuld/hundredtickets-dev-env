<?php
/**
 * Prints everything the static export needs to know about the blog as JSON. Run with "wp eval-file".
 */
global $post, $wpdb;

$result = array('urls' => array(), 'posts' => array(), 'report' => array());

$plugins = maybe_unserialize($wpdb->get_var("SELECT option_value FROM $wpdb->options WHERE option_name = 'active_plugins'"));
$result['report']['plugins the old site used'] = array_values((array) $plugins);
$result['report']['password protected (not exported)'] = array();
$result['report']['shortcodes without a plugin'] = array();

foreach (get_posts(array('post_type' => array('post', 'page'), 'post_status' => 'publish', 'numberposts' => -1,
    'suppress_filters' => true)) as $post) {

    if ($post->post_password !== '') {
        $result['report']['password protected (not exported)'][] = $post->post_name;
        continue;
    }

    setup_postdata($post);
    $url = get_permalink($post);
    $content = apply_filters('the_content', $post->post_content);
    $result['urls'][] = $url;

    if (preg_match_all('/\[([a-z][a-z0-9_-]+)(?:\s+[a-z_-]+=[^\]]*)?\]/i', wp_strip_all_tags($content), $matches)) {
        foreach ($matches[0] as $shortcode) {
            $result['report']['shortcodes without a plugin'][] = $post->post_name . ': ' . $shortcode;
        }
    }

    $result['posts'][] = array(
        'type' => $post->post_type,
        'slug' => $post->post_name,
        'url' => $url,
        'title' => html_entity_decode(get_the_title($post), ENT_QUOTES, 'UTF-8'),
        'date' => $post->post_type === 'post' ? get_the_time('F j, Y', $post) : '',
        'excerpt' => apply_filters('the_excerpt', get_the_excerpt($post)),
        'text' => trim(preg_replace('/\s+/u', ' ', html_entity_decode(wp_strip_all_tags($content), ENT_QUOTES, 'UTF-8')))
    );
}

echo json_encode($result, JSON_INVALID_UTF8_SUBSTITUTE);
