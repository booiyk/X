const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const base = path.join(__dirname, '..');
const html = readFileSync(path.join(base, 'index.html'), 'utf8');
const readData = (code) =>
  JSON.parse(readFileSync(path.join(base, 'public/wilayah', code + '.json'), 'utf8'));
const source = html.slice(
  html.search(/const REGION_CITIES\s*=/),
  html.indexOf('function sumHTML()'),
);
function boot(
  fetcher = async (url) => ({
    ok: true,
    json: async () => readData(url.split('/').at(-1).slice(0, -5)),
  }),
) {
  const fields = { districtCode: {}, villageCode: {}, note: {} };
  const form = {
    querySelector: (s) =>
      s.includes('districtCode')
        ? fields.districtCode
        : s.includes('villageCode')
          ? fields.villageCode
          : fields.note,
  };
  const state = { fetch: fetcher, esc: String, $: () => form, info: {}, step: 1 };
  const helpers = vm.runInNewContext(
    source +
      '\n({REGION_CITIES,PROV,cityCode,cityName,cityOptions,normalizeLocality,locationText,showLocalities,getLocalities,regionFields})',
    state,
  );
  return { helpers, state, form, fields };
}
test('wilayah snapshot has all provinces and city files with valid district and village parent codes', () => {
  const { PROV, REGION_CITIES } = boot().helpers;
  assert.equal(PROV.length, 38);
  assert.deepEqual(
    Array.from(PROV),
    Array.from(PROV).sort((a, b) => a.localeCompare(b, 'id')),
  );
  const cityCodes = Object.values(REGION_CITIES)
    .flat()
    .map(([code]) => code);
  assert.equal(cityCodes.length, 514);
  assert.equal(new Set(cityCodes).size, 514);
  assert.deepEqual(
    readdirSync(path.join(base, 'public/wilayah')).sort(),
    cityCodes.map((code) => code + '.json').sort(),
  );
  let districts = 0,
    villages = 0;
  for (const code of cityCodes) {
    const rows = readData(code);
    districts += rows.length;
    for (const [district, name, localities] of rows) {
      assert.ok(district.startsWith(code + '.') && name);
      villages += localities.length;
      for (const [village, label] of localities)
        assert.ok(village.startsWith(district + '.') && label);
    }
  }
  assert.equal(districts, 7285);
  assert.equal(villages, 83762);
});
test('Bandung city and regency are distinct and cannot be chosen from Bali', () => {
  const { cityOptions, cityName } = boot().helpers;
  const westJava = cityOptions('Jawa Barat', 'Kota Bandung');
  assert.match(westJava, /value="Kota Bandung" selected>Bandung \(Kota\)/);
  assert.match(westJava, /value="Kabupaten Bandung">Bandung \(Kabupaten\)/);
  assert.match(westJava, /Karawang/);
  assert.doesNotMatch(cityOptions('Bali', 'Kota Bandung'), /Bandung/);
  assert.equal(cityName('Jawa Barat', 'Bandung'), '');
  assert.equal(cityName('Jawa Barat', 'Karawang'), 'Kabupaten Karawang');
  assert.equal(cityName('Bali', 'Kota Bandung'), '');
});
test('a stale district response does not overwrite the new city; village resets across districts', async () => {
  const pending = {};
  const { helpers, state, form, fields } = boot(
    (url) =>
      new Promise((resolve) => {
        pending[url] = resolve;
      }),
  );
  state.info = { prov: 'Jawa Barat', city: 'Kota Bandung' };
  helpers.showLocalities(form);
  state.info = { prov: 'Bali', city: 'Kota Denpasar' };
  helpers.showLocalities(form);
  const finish = (code) =>
    pending['/wilayah/' + code + '.json']({ ok: true, json: async () => readData(code) });
  finish('51.71');
  await helpers.getLocalities('51.71');
  assert.match(fields.districtCode.innerHTML, /Denpasar/);
  finish('32.73');
  await helpers.getLocalities('32.73');
  assert.match(fields.districtCode.innerHTML, /Denpasar/);
  const [first, second] = readData('51.71'),
    [villageCode, village] = first[2][0];
  const initial = helpers.normalizeLocality({ ...state.info, districtCode: first[0], villageCode });
  assert.equal(initial.village, village);
  const next = helpers.normalizeLocality({ ...initial, districtCode: second[0] });
  assert.equal(next.district, second[1]);
  assert.equal(next.village, '');
});
test('optional localities fail open, international addresses keep text fields', async () => {
  const { helpers, state, form, fields } = boot(async () => ({ ok: false }));
  state.info = { prov: 'Jawa Barat', city: 'Kota Bandung' };
  helpers.showLocalities(form);
  await assert.rejects(helpers.getLocalities('32.73'));
  assert.equal(fields.districtCode.disabled, true);
  assert.match(fields.note.textContent, /tetap bisa melanjutkan/);
  const international = helpers.normalizeLocality({
    country: 'Malaysia',
    prov: 'Selangor',
    city: 'Petaling Jaya',
    districtCode: '32.73.01',
    village: 'Stale',
  });
  assert.equal(international.city, 'Petaling Jaya');
  assert.equal(international.village, '');
  const fieldsHTML = helpers.regionFields(international);
  assert.match(fieldsHTML, /<input name="city"/);
  assert.doesNotMatch(fieldsHTML, /districtCode/);
});
