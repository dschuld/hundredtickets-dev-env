/*
 * Crawls the local WordPress and writes a static copy that works on any web host.
 *
 * node export.js <wordpress url> <content.json> <output folder>
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {execFileSync} = require('child_process');
const cheerio = require('cheerio');

const [LOCAL, CONTENT, OUT] = process.argv.slice(2);
const SITE_URL = (process.env.SITE_URL || 'https://hundredtickets.net').replace(/\/$/, '');

//Links to these hosts are links to the blog itself
const OWN_HOSTS = new Set([new URL(LOCAL).host, new URL(SITE_URL).host]
        .concat((process.env.OLD_HOSTS || 'hundredtickets.net,www.hundredtickets.net').split(',')));
//Files on these hosts are copied into the site, because the hosts do not serve them reliably
const COPY_HOSTS = new Set(['drive.google.com', 'ajax.googleapis.com']);
//Parts of the page that need a server
const REMOVE = ['#respond', '.comments-link', '.edit-link', '.widget_meta', 'link[rel="pingback"]',
    'link[rel="EditURI"]', 'link[rel="shortlink"]', 'link[rel="alternate"]'];
const SKIP = /^\/(wp-admin|wp-login|wp-json|wp-cron|xmlrpc|wp-comments-post)|\/feed\/?$/;

const content = JSON.parse(fs.readFileSync(CONTENT, 'utf8'));
const report = Object.assign({}, content.report, {'broken links': {}, 'missing files': {}, 'external files not copied': {}});
const note = (section, item, page) => {
    (report[section][item] = report[section][item] || new Set()).add(page);
};

const resolved = new Map(); //requested path -> promise of the final path or null
const queue = [];
const written = new Set();

const write = (urlPath, data) => {
    const file = path.join(OUT, decodeURIComponent(urlPath));
    if (!path.resolve(file).startsWith(path.resolve(OUT))) {
        throw new Error('Path outside of the output folder: ' + urlPath);
    }
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, data);
    written.add(urlPath);
};

/** Returns the URL if it belongs to the blog, otherwise null. */
const ownUrl = (value, base) => {
    try {
        const url = new URL(value, new URL(base, LOCAL));
        return /^https?:$/.test(url.protocol) && OWN_HOSTS.has(url.host) ? url : null;
    } catch (e) {
        return null;
    }
};

/** Fetches a page or file of the blog, saves it and returns its final path (after redirects). */
const save = (requestPath, from, section) => {
    if (!resolved.has(requestPath)) {
        resolved.set(requestPath, (async () => {
            const response = await fetch(LOCAL + requestPath);
            const finalUrl = new URL(response.url);
            if (!response.ok) {
                return null;
            }
            const type = response.headers.get('content-type') || '';
            const finalPath = finalUrl.pathname;
            //WordPress answers requests for missing images with a similar page
            if (type.includes('text/html') && /\.(jpe?g|png|gif|svg|webp|pdf|mp[34]|css|js)$/i.test(requestPath)) {
                return null;
            }
            if (type.includes('text/html')) {
                if (!written.has(finalPath)) {
                    written.add(finalPath);
                    queue.push({path: finalPath, html: await response.text()});
                }
            } else if (!written.has(finalPath)) {
                written.add(finalPath);
                const data = Buffer.from(await response.arrayBuffer());
                write(finalPath, type.includes('text/css') ? await rewriteCss(data.toString('utf8'), finalPath) : data);
            }
            return finalPath;
        })());
    }
    return resolved.get(requestPath).then(result => {
        if (result === null) {
            note(section, requestPath, from);
        }
        return result;
    });
};

const copied = new Map();
const copyExternal = (url, from) => {
    if (!copied.has(url)) {
        const parsed = new URL(url);
        const id = parsed.searchParams.get('id') || path.basename(parsed.pathname);
        const name = id.replace(/[^\w.-]/g, '_') || crypto.createHash('sha1').update(url).digest('hex');
        let target = null;
        try {
            const tmp = path.join(OUT, '.download');
            fs.mkdirSync(OUT, {recursive: true});
            const type = execFileSync('curl', ['-sfL', '--max-time', '60', '-o', tmp, '-w', '%{content_type}', '--', url],
                    {encoding: 'utf8'});
            if (!type.includes('text/html')) {
                const extension = path.extname(name) ? '' : '.' + (type.split(';')[0].split('/')[1] || 'bin').replace('jpeg', 'jpg');
                target = '/external/' + name + extension;
                write(target, fs.readFileSync(tmp));
            }
            fs.rmSync(tmp, {force: true});
        } catch (e) {
            //Reported below
        }
        copied.set(url, target);
    }
    if (!copied.get(url)) {
        note('external files not copied', url, from);
    }
    return copied.get(url);
};

/** Returns the address of a file (image, script, style sheet) for the static site. */
const rewriteFile = async (value, page) => {
    const url = ownUrl(value, page);
    if (url) {
        const target = await save(url.pathname, page, 'missing files');
        return (target || url.pathname) + url.hash;
    }
    if (/^(https?:)?\/\//.test(value)) {
        const absolute = value.replace(/^(https?:)?\/\//, 'https://');
        return COPY_HOSTS.has(new URL(absolute).host) ? copyExternal(absolute, page) || absolute : absolute;
    }
    return value;
};

const rewriteLink = async (value, page) => {
    if (!value || /^(#|mailto:|tel:|javascript:|data:)/i.test(value)) {
        return value;
    }
    const url = ownUrl(value, page);
    if (!url) {
        return value;
    }
    if (SKIP.test(url.pathname)) {
        return '/';
    }
    //Only these parameters select a page. Everything else (such as ?replytocom=) is noise.
    const id = ['p', 'page_id', 'attachment_id', 'cat'].find(name => url.searchParams.has(name));
    const query = id ? '?' + id + '=' + url.searchParams.get(id) : '';
    const target = await save(url.pathname + query, page, 'broken links');
    return (target || url.pathname) + url.hash;
};

const replaceAsync = async (text, regex, replacer) => {
    const parts = await Promise.all([...text.matchAll(regex)].map(match => replacer(...match)));
    return text.replace(regex, () => parts.shift());
};

const rewriteCss = (css, page) => replaceAsync(css, /url\(\s*(['"]?)(.*?)\1\s*\)/g, async (all, quote, value) =>
    /^(data:|#)/.test(value) || !value ? all : 'url("' + await rewriteFile(value, page) + '")');

const rewriteSrcset = (value, page) => Promise.all(value.split(/,\s+/).map(async candidate => {
    const [url, ...size] = candidate.trim().split(/\s+/);
    return [await rewriteFile(url, page), ...size].join(' ');
})).then(list => list.join(', '));

const rewritePage = async (html, page) => {
    const $ = cheerio.load(html);
    const each = async (selector, attribute, rewrite) => {
        for (const element of $(selector).toArray()) {
            const value = $(element).attr(attribute);
            const result = value && await rewrite(value.trim(), page);
            if (value) {
                $(element).attr(attribute, result);
            }
        }
    };

    $(REMOVE.join(',')).remove();
    //Scripts for Internet Explorer 8 and older
    $('head').contents().filter((i, node) => node.type === 'comment').remove();
    $('#mc_embed_signup').closest('.widget').add('#mc_embed_signup').remove(); //Newsletter form
    $('meta[name="robots"][content*="noindex"]').remove();

    $('link[rel="canonical"]').remove();
    if (page !== '/404.html' && page !== '/search/') {
        $('head').append($('<link rel="canonical">').attr('href', SITE_URL + page));
    }

    await each('img, script, source, video, audio, embed', 'src', rewriteFile);
    await each('video', 'poster', rewriteFile);
    await each('img, source', 'srcset', rewriteSrcset);
    await each('link[rel~="stylesheet"], link[rel~="icon"], link[rel~="apple-touch-icon"]', 'href', rewriteFile);
    await each('a, area', 'href', rewriteLink);
    await each('[style*="url("]', 'style', rewriteCss);
    await each('iframe', 'src', async value => value.replace(/^(http:)?\/\//, 'https://'));

    for (const style of $('style').toArray()) {
        $(style).text(await rewriteCss($(style).text(), page));
    }
    //Addresses that PHP passes to the scripts
    $('script:not([src])').each((i, script) => {
        const text = $(script).html();
        $(script).text(text.replace(/https?:(\\?\/){2}([a-z0-9.:-]+)/gi, (all, slash, host) => OWN_HOSTS.has(host) ? '' : all));
    });

    $('form[role="search"], form.search-form').attr('action', '/search/').attr('method', 'get');
    return $;
};

(async function () {
    fs.rmSync(OUT, {recursive: true, force: true});

    for (const url of ['/', ...content.urls]) {
        await save(new URL(url, LOCAL).pathname + new URL(url, LOCAL).search, 'content list', 'broken links');
    }
    while (queue.length) {
        await Promise.all(queue.splice(0, 8).map(async item => {
            const $ = await rewritePage(item.html, item.path);
            write(item.path.endsWith('/') ? item.path + 'index.html' : item.path + '/index.html', $.html());
        }));
    }
    const pages = [...written].filter(file => file.endsWith('/index.html')).length;

    //Pages that WordPress creates on the fly
    let $ = await rewritePage(await (await fetch(LOCAL + '/this-page-does-not-exist-404/')).text(), '/404.html');
    write('/404.html', $.html());

    $ = await rewritePage(await (await fetch(LOCAL + '/?s=nothingtofindhere')).text(), '/search/');
    $('title').text('Search | ' + new URL(SITE_URL).host);
    $('#content').html('<header class="page-header"><h1 class="page-title">Search Results for: ' +
            '<span id="static-search-query"></span></h1></header><div id="static-search"></div>');
    write('/search/index.html', $.html());

    //The files and images that the scripts load by themselves
    const theme = '/wp-content/themes/twentythirteen-hundredtickets/js/';
    const themeFolder = path.join(process.env.THEME_DIR, 'js');
    for (const file of ['tripOptions.json', 'mapStyle.json', 'data', 'icons']) {
        fs.cpSync(path.join(themeFolder, file), path.join(OUT, theme, file), {recursive: true});
    }

    const excerpts = {};
    const index = [];
    for (const post of content.posts) {
        const $ = await rewritePage(post.excerpt, new URL(post.url).pathname);
        const excerpt = $('body').html();
        const url = new URL(post.url).pathname;
        excerpts[post.slug] = {url, excerpt};
        index.push({title: post.title, url, date: post.date, excerpt, text: post.text});
    }
    write('/excerpts.json', JSON.stringify(excerpts));
    write('/search-index.json', JSON.stringify(index));

    const places = ['places', 'routes'].flatMap(name =>
        JSON.parse(fs.readFileSync(path.join(themeFolder, 'data', name + '.json'), 'utf8')));
    report['map items whose blog post is missing'] = places.filter(item =>
        item.content && item.content.blog && !excerpts[item.content.blog]).map(item => item.name + ': ' + item.content.blog);

    for (const section of Object.keys(report)) {
        if (!Array.isArray(report[section])) {
            report[section] = Object.fromEntries(Object.entries(report[section]).map(([key, value]) => [key, [...value].slice(0, 5)]));
        }
    }
    fs.writeFileSync(OUT.replace(/\/$/, '') + '-report.json', JSON.stringify(report, null, 2));
    console.log(pages + ' pages, ' + written.size + ' files');
    for (const [section, items] of Object.entries(report)) {
        console.log(section + ': ' + (Array.isArray(items) ? items : Object.keys(items)).length);
    }
})().catch(error => {
    console.error(error);
    process.exit(1);
});
