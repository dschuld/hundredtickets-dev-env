/*
 * Opens the exported site in a real browser and checks every feature of the old blog.
 *
 * node verify.js <output folder> [screenshot folder]
 *
 * Needs Playwright with Chromium. The server below only serves files, just like the final web host.
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const {chromium} = require('playwright');

const ROOT = path.resolve(process.argv[2]);
const SHOTS = process.argv[3];
const PORT = 8090;
const BASE = 'http://localhost:' + PORT;
const JS = '/wp-content/themes/twentythirteen-hundredtickets/js/';
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.woff': 'font/woff'};

const missing = new Set();
const server = http.createServer((request, response) => {
    let file = path.join(ROOT, decodeURIComponent(new URL(request.url, BASE).pathname));
    if (file.startsWith(ROOT) && fs.existsSync(file) && fs.statSync(file).isDirectory()) {
        file = path.join(file, 'index.html');
    }
    if (!file.startsWith(ROOT) || !fs.existsSync(file)) {
        missing.add(request.url + ' (on ' + (request.headers.referer || '-') + ')');
        response.writeHead(404, {'content-type': TYPES['.html']});
        return response.end(fs.readFileSync(path.join(ROOT, '404.html')));
    }
    response.writeHead(200, {'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream'});
    response.end(fs.readFileSync(file));
});

const readJson = file => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
const places = readJson(JS + 'data/places.json');
const routes = readJson(JS + 'data/routes.json');
const photos = readJson(JS + 'data/photos.json');
const excerpts = readJson('excerpts.json');

let failures = 0;
const check = async (name, test) => {
    try {
        const detail = await test();
        console.log('ok    ' + name + (detail ? ' (' + detail + ')' : ''));
    } catch (error) {
        failures++;
        console.log('FAIL  ' + name + ': ' + error.message.split('\n')[0]);
    }
};
const assert = (condition, message) => {
    if (!condition) {
        throw new Error(message);
    }
};

(async function () {
    server.listen(PORT);
    const browser = await chromium.launch();
    const context = await browser.newContext({viewport: {width: 1300, height: 900}, deviceScaleFactor: SHOTS ? 2 : 1});
    const page = await context.newPage();
    const errors = [];
    const hosts = new Set();
    page.on('pageerror', error => errors.push(error.message));
    context.on('request', request => hosts.add(new URL(request.url()).host));

    const shot = async name => {
        if (SHOTS) {
            await page.waitForTimeout(1200);
            fs.mkdirSync(SHOTS, {recursive: true});
            await page.screenshot({path: path.join(SHOTS, name + '.png')});
        }
    };
    const open = async url => {
        await page.goto(BASE + url);
        await page.waitForFunction(() => window.map && window.map.getProjection && window.map.getProjection() &&
                window.trip.getPlaces().length && window.trip.getRoutes().length, null, {timeout: 30000});
        //Google covers the map with a message when no API key is set
        await page.waitForTimeout(1500);
        await page.evaluate(() => {
            let message = document.querySelector('#googleMap .dismissButton');
            while (message && !message.parentElement.querySelector('.gm-style')) {
                message = message.parentElement;
            }
            if (message) {
                message.remove();
            }
        });
    };
    /** Position of a map coordinate on the screen. */
    const pixel = (lat, lng) => page.evaluate(([lat, lng]) => {
        const point = s11.util.fromLatLngToPoint(new google.maps.LatLng(lat, lng), map);
        const box = document.getElementById('googleMap').getBoundingClientRect();
        return {x: point.x + box.left, y: point.y + box.top};
    }, [lat, lng]);
    const view = (lat, lng, zoom) => page.evaluate(async ([lat, lng, zoom]) => {
        map.setZoom(zoom);
        map.setCenter({lat, lng});
        await new Promise(resolve => {
            google.maps.event.addListenerOnce(map, 'idle', resolve);
            setTimeout(resolve, 4000);
        });
    }, [lat, lng, zoom]).then(() => page.waitForTimeout(500));
    const popup = title => page.waitForFunction(title => {
        const element = document.querySelector('#iw-container .iw-title');
        return element && element.offsetWidth && element.textContent === title;
    }, title, {timeout: 5000});
    const place = name => places.find(item => item.name === name);

    await open('/');
    await shot('home');

    await check('all routes and places are on the map', async () => {
        const count = await page.evaluate(() => ({
            places: trip.getPlaces().length, legs: trip.getRoutes().reduce((sum, route) => sum + route.getLegs().length, 0)}));
        assert(count.places === places.length && count.legs === routes.length, JSON.stringify(count));
        return count.legs + ' legs, ' + count.places + ' places';
    });

    await check('every place opens its popup', async () => {
        for (let i = 0; i < places.length; i++) {
            const item = places[i];
            await page.evaluate(i => {
                const marker = trip.getPlaces()[i].getMarker();
                map.setCenter(marker.getPosition());
                map.setZoom(10);
                google.maps.event.trigger(marker, 'click', {latLng: marker.getPosition()});
            }, i);
            await popup(item.name);
            const html = await page.innerHTML('#iw-container .iw-content');
            if (item.content.blog) {
                assert(html.includes('more-link') && html.includes(excerpts[item.content.blog].url), item.name + ': no blog excerpt');
            } else {
                assert(html.includes('youtube') && html.includes(item.content.youtube), item.name + ': no video');
            }
        }
    });

    await check('every route leg with content opens its popup', async () => {
        const legs = routes.map((leg, i) => ({leg, i})).filter(item => item.leg.content);
        for (const {leg, i} of legs) {
            await page.evaluate(i => {
                const leg = trip.getRoutes()[0].getLegs()[i];
                const path = leg.getPath();
                google.maps.event.trigger(leg, 'click', {latLng: path.getAt(Math.floor(path.getLength() / 2))});
            }, i);
            await popup(leg.name);
            const text = (await page.textContent('#iw-container .iw-content')).trim();
            assert(text.length > 10, leg.name + ': empty popup "' + text + '"');
        }
        return legs.length + ' legs';
    });

    await check('places with a zoom limit appear only when zoomed in', async () => {
        for (const item of places.filter(item => item.zoom)) {
            const visible = () => page.evaluate(i => !!trip.getPlaces()[i].getMarker().getMap(), places.indexOf(item));
            await view(item.location.coordinates[1], item.location.coordinates[0], item.zoom.min - 1);
            assert(!(await visible()), item.name + ' is visible too early');
            await view(item.location.coordinates[1], item.location.coordinates[0], item.zoom.min);
            assert(await visible(), item.name + ' does not appear');
        }
    });

    await check('mouse: hover shows the name of a place', async () => {
        await open('/');
        const [lng, lat] = place('Yunnan').location.coordinates;
        await view(lat, lng, 6);
        const point = await pixel(lat, lng);
        await page.mouse.move(point.x, point.y - 15, {steps: 5});
        await page.waitForFunction(() => $('#gm-style-tt').is(':visible') && $('#gm-style-tt').text() === 'Yunnan', null, {timeout: 5000});
    });

    await check('mouse: click on a place opens the popup', async () => {
        const [lng, lat] = place('Yunnan').location.coordinates;
        const point = await pixel(lat, lng);
        await page.mouse.click(point.x, point.y - 15);
        await popup('Yunnan');
        await shot('popup');
    });

    await check('popup: "Continue reading" loads the post and hides the map', async () => {
        await page.evaluate(() => { window.stillTheSamePage = true; });
        await page.click('#iw-container .more-link');
        await page.waitForFunction(() => document.querySelector('#content .entry-title') &&
                document.querySelector('#content .entry-title').textContent.trim() === 'Yunnan' && /^\/yunnan\/?$/.test(location.pathname));
        assert(await page.evaluate(() => window.stillTheSamePage), 'the whole page was reloaded');
        assert(await page.evaluate(() => $('.site-header').hasClass('nav-up')), 'the map is still open');
        assert((await page.title()).includes('Yunnan'), 'wrong title');
        await shot('post');
    });

    await check('browser back button returns to the overview', async () => {
        await page.goBack();
        await page.waitForFunction(() => location.pathname === '/' && document.querySelectorAll('#content article').length > 1);
    });

    await check('"Show Map" and "Hide Map" menu items', async () => {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(1300);
        if (await page.locator('.show-map a').count()) {
            await page.click('.show-map a');
        }
        await page.click('.hide-map a');
        await page.waitForTimeout(1300);
        assert(await page.evaluate(() => document.querySelector('#googleMap').getBoundingClientRect().bottom <= 1), 'not hidden');
        await page.click('.show-map a');
        await page.waitForTimeout(1300);
        assert(await page.evaluate(() => document.querySelector('#googleMap').getBoundingClientRect().top === 0), 'not shown');
    });

    await check('scrolling down hides the map, scrolling up shows it', async () => {
        await page.mouse.move(650, 850);
        await page.mouse.wheel(0, 900);
        await page.waitForFunction(() => $('.site-header').hasClass('nav-up'));
        await page.mouse.wheel(0, -3000);
        await page.waitForFunction(() => $('.site-header').hasClass('nav-down'));
    });

    await check('mouse: click on a route opens the popup', async () => {
        await open('/');
        const point = await page.evaluate(async () => {
            const path = trip.getRoutes()[0].getLegs()[1].getPath();
            const middle = path.getAt(Math.floor(path.getLength() / 2));
            return {lat: middle.lat(), lng: middle.lng()};
        });
        await view(point.lat, point.lng, 6);
        const position = await pixel(point.lat, point.lng);
        await page.mouse.move(position.x, position.y, {steps: 5});
        await page.waitForFunction(() => $('#gm-style-tt').is(':visible'), null, {timeout: 5000});
        await page.mouse.click(position.x, position.y);
        await popup(routes[1].name);
    });

    await check('help button opens and closes the info box', async () => {
        await page.click('#top-center-controls .control-button-div');
        await page.waitForSelector('#about-window', {state: 'visible'});
        await shot('help');
        await page.click('#about-window-close-button a');
        await page.waitForSelector('#about-window', {state: 'hidden'});
    });

    if (photos.length) {
        await check('Flickr photos: preview on hover, Flickr page on click', async () => {
            //The photo that is farthest away from all others, because close ones are combined into one icon
            const distance = photo => Math.min(...photos.filter(other => other !== photo)
                    .map(other => Math.hypot(other.lat - photo.lat, other.lng - photo.lng)));
            const photo = photos.reduce((best, item) => distance(item) > distance(best) ? item : best);
            await open('/');
            await view(photo.lat, photo.lng, 12);
            const point = await pixel(photo.lat, photo.lng);
            await page.mouse.move(point.x, point.y - 10, {steps: 5});
            await page.waitForFunction(() => $('#photoFeed-window').is(':visible'), null, {timeout: 5000});
            const picture = await page.getAttribute('#photoFeed-window img', 'src');
            assert(photos.some(item => item.picture === picture), 'wrong picture');
            await shot('photo');
            const [flickr] = await Promise.all([context.waitForEvent('page', {timeout: 5000}), page.mouse.click(point.x, point.y - 10)]);
            await flickr.close();
            return photos.length + ' photos';
        });
    } else {
        console.log('skip  Flickr photos (photos.json is empty)');
    }

    await check('menu "Home", older posts, gallery image', async () => {
        await open('/');
        const about = await page.evaluate(() => [...document.querySelectorAll('.nav-menu a')]
            .find(link => link.textContent.trim() === 'About').getAttribute('href'));
        await open(about);
        await page.click('.home-menu a');
        await page.waitForFunction(() => location.pathname === '/' && document.querySelectorAll('#content article').length > 1);
        if (await page.locator('.nav-previous a').count()) {
            await page.click('.nav-previous a');
            await page.waitForFunction(() => /^\/page\/2\/?$/.test(location.pathname) && document.querySelectorAll('#content article').length);
        }
        const gallery = Object.values(excerpts).map(post => post.url)
                .find(url => fs.readFileSync(path.join(ROOT, url, 'index.html'), 'utf8').includes('gallery-icon'));
        if (gallery) {
            await open(gallery);
            await page.locator('.gallery-icon a').first().click();
            await page.waitForFunction(url => location.pathname !== url && document.querySelector('.attachment img'), gallery);
            await shot('gallery-image');
        }
        return gallery || 'no gallery in the content';
    });

    await check('search', async () => {
        const word = place('Gobi Trip').name.split(' ')[0];
        await page.goto(BASE + '/');
        await page.evaluate(word => {
            $('.search-field').val(word);
            $('.search-form').first().submit();
        }, word);
        await page.waitForSelector('#static-search article .entry-title a');
        const titles = await page.locator('#static-search .entry-title a').allInnerTexts();
        assert(titles.some(title => title.toLowerCase().includes(word.toLowerCase())), 'post not found: ' + titles);
        await shot('search');
        return titles.length + ' result(s) for "' + word + '"';
    });

    await check('every exported page opens without script errors or missing files', async () => {
        const pages = fs.readdirSync(ROOT, {recursive: true}).filter(file => path.basename(file) === 'index.html');
        //Google Maps is tested above. Without it this check is quick
        const quick = await context.newPage();
        const quickErrors = [];
        await quick.route(/^https?:\/\/(?!localhost)/, route => route.abort());
        quick.on('pageerror', error => quickErrors.push(error.message));
        for (const file of pages) {
            await quick.goto(BASE + '/' + encodeURI(path.dirname(file) === '.' ? '' : path.dirname(file) + '/'));
            const broken = await quick.evaluate(() => [...document.images].filter(image => image.complete && !image.naturalWidth &&
                    new URL(image.src, location).host === location.host).map(image => image.src));
            assert(!broken.length, file + ': broken image ' + broken[0]);
        }
        const other = quickErrors.filter(message => !/google|s11|factory/.test(message));
        assert(!other.length, other[0]);
        await quick.close();
        assert(!missing.size, 'missing: ' + [...missing].slice(0, 5).join(', '));
        return pages.length + ' pages';
    });

    await check('no script errors', async () => assert(!errors.length, [...new Set(errors)].join(' | ')));
    await check('no requests to services that are gone', async () => {
        const gone = [...hosts].filter(host => /amazonaws|appspot|drive\.google|hundredtickets|fusiontables/.test(host));
        assert(!gone.length, gone.join(', '));
        return 'uses ' + [...hosts].filter(host => !host.startsWith('localhost')).join(', ');
    });

    if (SHOTS) {
        await page.setViewportSize({width: 390, height: 800});
        await open('/');
        await shot('phone');
    }
    await browser.close();
    server.close();
    console.log(failures ? failures + ' check(s) failed' : 'All checks passed');
    process.exit(failures ? 1 : 0);
})();
