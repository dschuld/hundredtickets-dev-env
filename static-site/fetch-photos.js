/*
 * Saves the geotagged photos of the public Flickr feeds as photos.json, in the format that the map reads.
 *
 * node fetch-photos.js <tripOptions.json> <photos.json>
 *
 * A Flickr feed contains the latest 20 photos of a tag, which is also what the original site showed.
 */
const fs = require('fs');
const {execFileSync} = require('child_process');

const [OPTIONS, TARGET] = process.argv.slice(2);
const options = JSON.parse(fs.readFileSync(OPTIONS, 'utf8'));
const photos = new Map();

for (const tag of options.flickrTags.split(',')) {
    const url = 'https://api.flickr.com/services/feeds/geo/?id=' + encodeURIComponent(options.flickrId) +
            '&lang=en-us&format=json&nojsoncallback=1&georss=true&tagmode=any&tags=' + encodeURIComponent(tag);
    const text = execFileSync('curl', ['-sfL', '--max-time', '60', url], {encoding: 'utf8'});
    //Flickr escapes single quotes, which is not valid JSON
    const items = JSON.parse(text.replace(/\\'/g, "'")).items;
    console.log(tag + ': ' + items.length + ' photos');
    for (const item of items) {
        if (item.latitude && item.longitude) {
            photos.set(item.link, {
                link: item.link,
                picture: item.media.m.replace(/^http:/, 'https:'),
                lat: Number(item.latitude),
                lng: Number(item.longitude)
            });
        }
    }
}
fs.writeFileSync(TARGET, JSON.stringify([...photos.values()], null, 1));
