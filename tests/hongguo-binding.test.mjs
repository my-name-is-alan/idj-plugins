// Offline contract checks: node --experimental-vm-modules --test tests/hongguo-binding.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, createCipheriv, randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import vm from 'node:vm';

const bundle = JSON.parse(readFileSync(new URL('../packages/hongguo.idjplugin', import.meta.url), 'utf8'));
const source = bundle.files[bundle.manifest.entry];
const fixture = {
  device_id_str: '9000000000000000001', install_id_str: '9000000000000000002',
  device_token: 'fixture-device-token', klink_egdi: 'fixture-egdi/+=',
};
const oldIdentity = {
  device_id: '8000000000000000001', iid: '8000000000000000002',
  cdid: '00000000-0000-4000-8000-000000000000', openudid: '0000000000000000', registeredAt: 1,
};

async function runtime({ storage = new Map(), reply = fixture, request } = {}) {
  const requests = [], signs = [], identities = [];
  const host = {
    codec: { convert: (data, from, to) => Buffer.from(String(data), from).toString(to) },
    crypto: {
      randomHex: n => randomBytes(n).toString('hex'),
      md5: (data, o) => createHash('md5').update(Buffer.from(data, o.in)).digest(o.out),
      sha512: (data, o) => createHash('sha512').update(Buffer.from(data, o.in)).digest(o.out),
      aes: o => {
        const key = Buffer.from(o.key, o.keyEncoding);
        const cipher = createCipheriv(`aes-${key.length * 8}-cbc`, key, Buffer.from(o.iv, o.ivEncoding));
        return Buffer.concat([cipher.update(Buffer.from(o.data, o.in)), cipher.final()]).toString(o.out);
      },
    },
    storage: {
      get: key => structuredClone(storage.get(key)),
      set: (key, value) => storage.set(key, structuredClone(value)),
      remove: key => storage.delete(key),
    },
    http: {
      allowed: () => true,
      request: async options => {
        requests.push(options);
        if (request) return request(options);
        if (options.url.includes('/device_register/')) return { status: 200, body: JSON.stringify(reply) };
        return { status: 200, headers: { date: new Date().toUTCString() }, body: '{"code":0,"data":{}}' };
      },
    },
    error: (code, message) => Object.assign(new Error(message), { code }),
    log: () => {},
  };
  const module = new vm.SourceTextModule(source + `
    export const review = {
      ensureDevice, registerPlayerV5, loadSavedPlayerV5, savePlayerV5,
      playerBasePairs, playerBindingHeaders, needsPlayerBindingMigration,
      tryPreload, trySingleV5, tryTab, tryIdentityPlay, materialize, fetchAppDirectory,
      observeSign(observer) {
        const original = signV5;
        signV5 = function (...args) {
          const result = original(...args);
          observer(args[0], result);
          return result;
        };
      },
      stubPlayback(observer) {
        tryIdentityPlay = async function (vid, offset, identity) {
          observer(identity);
          return { result: { streams: [{ url: 'https://media.example.test/video.mp4', format: 'mp4' }] },
            stats: { sawEmpty: false, netErr: 0, gotHttp: 1 } };
        };
      },
    };
  `, { context: vm.createContext({ host }) });
  await module.link(() => { throw new Error('Offline tests forbid imports'); });
  await module.evaluate({ timeout: 15000 });
  const api = module.namespace.review;
  api.observeSign((pairs, signed) => signs.push({ pairs: structuredClone(pairs), query: signed.query }));
  return {
    api, plugin: module.namespace.default, requests, signs, storage, identities,
    stubPlayback: () => api.stubPlayback(identity => identities.push(structuredClone(identity))),
  };
}

function assertBinding(identity, expected = fixture) {
  assert.equal(identity.device_id, expected.device_id_str);
  assert.equal(identity.iid, expected.install_id_str);
  assert.equal(identity.device_token, expected.device_token || '');
  assert.equal(identity.klink_egdi, expected.klink_egdi || '');
}

test('bundle integrity matches the exact entry bytes', () => {
  const hash = 'sha256-' + createHash('sha256').update(source, 'utf8').digest('base64');
  assert.equal(bundle.manifest.integrity.files[bundle.manifest.entry], hash);
});

test('tt-data registration retains bindings across saved-cache reload', async () => {
  const r = await runtime();
  const id = await r.api.registerPlayerV5(true);
  assertBinding(id);
  r.api.savePlayerV5(id);
  const reboot = await runtime({ storage: r.storage });
  assertBinding(reboot.api.loadSavedPlayerV5());
  assert.equal(reboot.api.needsPlayerBindingMigration(reboot.api.loadSavedPlayerV5()), false);
  assert.equal(r.requests.filter(x => x.url.includes('/device_register/')).length, 1);
});

test('legacy registration and its V5 fallback retain the same bindings', async () => {
  const r = await runtime({ request: async o => o.url.includes('log.snssdk.com/')
    ? { status: 200, body: JSON.stringify(fixture) } : { status: 503, body: '' } });
  const id = await r.api.registerPlayerV5(true);
  assertBinding(id);
  const reboot = await runtime({ storage: r.storage });
  assertBinding(await reboot.api.ensureDevice(false));
  assert.equal(reboot.requests.length, 0);
  assert.equal(r.requests.filter(x => x.url.includes('log.snssdk.com/')).length, 1);
});

test('each binding remains optional when the registration server omits it', async t => {
  for (const fields of [{ device_token: 'only-token' }, { klink_egdi: 'only-egdi' }, {}]) {
    await t.test(Object.keys(fields).join('+') || 'neither field', async () => {
      const reply = { device_id_str: fixture.device_id_str, install_id_str: fixture.install_id_str, ...fields };
      const r = await runtime({ reply });
      const id = await r.api.registerPlayerV5(true);
      assertBinding(id, reply);
      r.api.savePlayerV5(id);
      const reboot = await runtime({ storage: r.storage });
      const cached = reboot.api.loadSavedPlayerV5();
      assertBinding(cached, reply);
      assert.equal(reboot.api.needsPlayerBindingMigration(cached), false);
    });
  }
});

test('all playback paths sign EGDI and send the token from the same identity', async () => {
  const r = await runtime();
  const first = { ...oldIdentity, device_token: 'token-one', klink_egdi: 'egdi-one/+=' };
  const second = { ...oldIdentity, device_id: '7000000000000000001', iid: '7000000000000000002',
    device_token: 'token-two', klink_egdi: 'egdi-two' };
  await Promise.all([first, second].flatMap(id => ['tryPreload', 'trySingleV5', 'tryTab'].map(name =>
    r.api[name]('9000000000000000003', 0, id, true, [], { sawEmpty: false, netErr: 0, gotHttp: 0 }))));
  assert.equal(r.requests.length, 22);
  for (const request of r.requests) {
    const url = new URL(request.url);
    const id = url.searchParams.get('device_id') === first.device_id ? first : second;
    assert.equal(url.searchParams.get('iid'), id.iid);
    assert.equal(url.searchParams.get('klink_egdi'), id.klink_egdi);
    assert.equal(request.headers['x-tt-dt'], id.device_token);
    assert.ok(request.headers['x-medusa']);
    const signed = r.signs.find(x => x.query === url.search.slice(1));
    assert.ok(signed, 'HTTP query must be the exact output of the real signer');
    assert.equal(signed.pairs.find(x => x[0] === 'klink_egdi')?.[1], id.klink_egdi,
      'EGDI must enter the query before signing');
  }
});

test('invalid bindings cannot enter query strings or request headers', async () => {
  const r = await runtime();
  for (const value of ['bad\r\nheader', 'has space', '非ASCII', 'x'.repeat(4097), {}, 123]) {
    const id = { ...oldIdentity, device_token: value, klink_egdi: value };
    assert.equal(r.api.playerBasePairs(id).some(x => x[0] === 'klink_egdi'), false);
    assert.equal(r.api.playerBindingHeaders({}, id)['x-tt-dt'], undefined);
  }
});

test('legacy saved identity refreshes once, concurrent plays share it, restart reuses it', async () => {
  const storage = new Map([['hg.player.v5.v1', oldIdentity]]);
  const r = await runtime({ storage, request: async o => {
    if (o.url.includes('/device_register/')) {
      await new Promise(resolve => setTimeout(resolve, 10));
      return { status: 200, body: JSON.stringify(fixture) };
    }
    return { status: 200, headers: { date: new Date().toUTCString() }, body: '' };
  } });
  r.stubPlayback();
  await Promise.all([r.plugin.play({ episodeId: '9000000000000000003' }),
    r.plugin.play({ episodeId: '9000000000000000004' })]);
  assert.equal(r.requests.filter(x => x.url.includes('/device_register/')).length, 1);
  assert.equal(r.identities.length, 2);
  r.identities.forEach(id => assertBinding(id));
  const reboot = await runtime({ storage });
  reboot.stubPlayback();
  await reboot.plugin.play({ episodeId: '9000000000000000003' });
  assertBinding(reboot.identities[0]);
  assert.equal(reboot.requests.filter(x => x.url.includes('/device_register/')).length, 0);
});

test('failed cache migration preserves the usable identity and avoids repeated refreshes', async () => {
  const storage = new Map([['hg.player.v5.v1', oldIdentity]]);
  const r = await runtime({ storage, request: async o => o.url.includes('/device_register/')
    ? { status: 503, body: '' } : { status: 200, headers: { date: new Date().toUTCString() }, body: '' } });
  r.stubPlayback();
  await r.plugin.play({ episodeId: '9000000000000000003' });
  const registrations = r.requests.filter(x => x.url.includes('/device_register/')).length;
  assert.equal(registrations, 3, 'existing tt-data URLs and the legacy registration are tried once');
  await r.plugin.play({ episodeId: '9000000000000000004' });
  assert.equal(r.requests.filter(x => x.url.includes('/device_register/')).length, registrations);
  assert.ok(r.identities.every(id => id.device_id === oldIdentity.device_id));
});

test('single_v5 targets reading.snssdk.com first with 74732 profile and device_level=4', async () => {
  const r = await runtime();
  await r.api.trySingleV5('9000000000000000003', 0, oldIdentity, true, [], { sawEmpty: false, netErr: 0, gotHttp: 0 });
  assert.equal(r.requests.length, 5);
  const firstUrl = new URL(r.requests[0].url);
  assert.equal(firstUrl.hostname, 'reading.snssdk.com');
  assert.equal(firstUrl.pathname, '/novel/player/video_model/v1/');
  assert.equal(firstUrl.searchParams.get('version_code'), '74732');
  assert.equal(firstUrl.searchParams.get('version_name'), '7.4.7.32');
  const singleBody = JSON.parse(gunzipSync(Buffer.from(r.requests[0].body, 'base64')).toString('utf8'));
  assert.equal(singleBody.video_id, '9000000000000000003');
  assert.equal(singleBody.biz_param.device_level, 4);
  assert.equal(singleBody.biz_param.video_platform, 1024);

  await r.api.tryPreload('9000000000000000003', 0, oldIdentity, true, [], { sawEmpty: false, netErr: 0, gotHttp: 0 });
  const preBody = JSON.parse(gunzipSync(Buffer.from(r.requests[5].body, 'base64')).toString('utf8'));
  assert.equal(preBody.biz_param.device_level, 4);
});

test('tryIdentityPlay prefers single_v5 1080p in one hop and upgrades degraded 720p via preload', async () => {
  const mkModel = defs => ({
    video_list: defs.map(([def, codec]) => ({
      main_url: `https://media.example.test/${def}-${codec}.mp4`,
      definition: def,
      codec_type: codec,
      bitrate: 1000000,
    })),
  });
  const fast = await runtime({
    request: async o => {
      if (o.url.includes('reading.snssdk.com/novel/player/video_model/v1/')) {
        return { status: 200, body: JSON.stringify({ code: 0, data: { video_model: JSON.stringify(mkModel([['1080p', 'bytevc1'], ['720p', 'bytevc1']])) } }) };
      }
      return { status: 200, body: '' };
    },
  });
  const res1 = await fast.api.tryIdentityPlay('9000000000000000003', 0, oldIdentity, true, []);
  assert.equal(res1.result.streams[0].name, '1080p');
  assert.equal(fast.requests.length, 1);

  const upgraded = await runtime({
    request: async o => {
      if (o.url.includes('reading.snssdk.com/novel/player/video_model/v1/')) return { status: 200, body: '' };
      if (o.url.includes('/novel/player/video_model/v1/')) {
        return { status: 200, body: JSON.stringify({ code: 0, data: { video_model: JSON.stringify(mkModel([['720p', 'bytevc1']])) } }) };
      }
      if (o.url.includes('/novel/player/multi_video_model/preload/v1')) {
        return {
          status: 200,
          body: JSON.stringify({ code: 0, data: { '1004': { '9000000000000000003': { video_model: JSON.stringify(mkModel([['1080p', 'bytevc1'], ['720p', 'bytevc1']])) } } } }),
        };
      }
      return { status: 200, body: '' };
    },
  });
  const res2 = await upgraded.api.tryIdentityPlay('9000000000000000003', 0, oldIdentity, true, []);
  assert.equal(res2.result.streams[0].name, '1080p');
});

test('materialize negotiates fallback_api when 1080p is bytevc2 and inline maxHeight is 720p', async () => {
  const r = await runtime({
    request: async o => {
      if (o.url.includes('vas-lf-x.snssdk.com/video/fplay') && o.url.includes('codec_type=1')) {
        return {
          status: 200,
          body: JSON.stringify({
            code: 0,
            video_info: {
              code: 0,
              data: {
                video_list: [
                  { main_url: 'https://media.example.test/1080p-hevc.mp4', definition: '1080p', codec_type: 'bytevc1', bitrate: 2000000 },
                ],
              },
            },
          }),
        };
      }
      return { status: 200, body: '' };
    },
  });
  const out = await r.api.materialize({
    fallback_api: 'https://vas-lf-x.snssdk.com/video/fplay?video_id=1',
    video_list: [
      { main_url: 'https://media.example.test/1080p-vc2.mp4', definition: '1080p', codec_type: 'bytevc2', bitrate: 2000000 },
      { main_url: 'https://media.example.test/720p-h264.mp4', definition: '720p', codec_type: 'h264', bitrate: 1000000 },
      { main_url: 'https://media.example.test/480p-h264.mp4', definition: '480p', codec_type: 'h264', bitrate: 500000 },
    ],
  }, true);
  assert.equal(out.streams[0].name, '1080p');
  assert.ok(r.requests.some(x => x.url.includes('vas-lf-x.snssdk.com/video/fplay')));
});

test('fetchAppDirectory falls back to reading/hl/lf hosts when sinfonlinea/b/c return empty', async () => {
  const r = await runtime({
    request: async o => {
      if (o.url.includes('/device_register/')) return { status: 200, body: JSON.stringify(fixture) };
      if (o.url.includes('api5-normal-lf.fqnovel.com/reading/bookapi/directory/all_items/v')) {
        return {
          status: 200,
          body: JSON.stringify({
            code: 0,
            data: { book_info: { book_name: '测试剧' }, item_data_list: [{ item_id: '9000000000000000010', title: '第1集' }] },
          }),
        };
      }
      if (o.url.includes('/directory/all_items/v')) return { status: 200, body: '' };
      return { status: 200, headers: { date: new Date().toUTCString() }, body: '' };
    },
  });
  const dir = await r.api.fetchAppDirectory('7700000000000000001');
  assert.equal(dir?.episodes?.[0]?.id, '9000000000000000010');
});


test('accountHistory prefers explicit Web episode number over a truncated vid_list', async () => {
  const vids = Array.from({ length: 20 }, (_, i) => String(960000 + i + 1));
  const r = await runtime({
    request: async o => {
      if (o.url.includes('/device_register/')) return { status: 200, body: JSON.stringify(fixture) };
      if (o.url.includes('/reading/bookapi/read_progress/list/v1/')) {
        return { status: 200, body: JSON.stringify({ code: 0, data: { video_data: [] } }) };
      }
      if (o.url.includes('/api/pc/watch-history')) {
        return {
          status: 200,
          body: JSON.stringify({
            isSuccess: true,
            data: { list: [{
              series_id: '76001',
              item_id: vids[12],
              watched_episode: 13,
              read_timestamp_ms: 1700000100000,
              series_detail: {
                series_id: '76001',
                series_name: '网页显式集数优先剧',
                vid_list: vids.slice(0, 5),
              },
            }] },
          }),
        };
      }
      return { status: 200, headers: { date: new Date().toUTCString() }, body: '' };
    },
  });
  const res = await r.plugin.accountHistory();
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].episodeId, vids[12]);
  assert.equal(res.items[0].episodeNumber, 13);
});

test('accountHistory keeps newer Web vid_list episode instead of older App explicit episode', async () => {
  const vids = Array.from({ length: 20 }, (_, i) => String(970000 + i + 1));
  const r = await runtime({
    request: async o => {
      if (o.url.includes('/device_register/')) return { status: 200, body: JSON.stringify(fixture) };
      if (o.url.includes('/reading/bookapi/read_progress/list/v1/')) {
        return {
          status: 200,
          body: JSON.stringify({
            code: 0,
            data: {
              video_data: [{
                book_id_str: '76002',
                item_id: vids[4],
                vid_index: 5,
                current_play_time: 12000,
                current_total_time: 60000,
                read_timestamp_ms: 1700000200000,
              }],
            },
          }),
        };
      }
      if (o.url.includes('/api/pc/watch-history')) {
        return {
          status: 200,
          body: JSON.stringify({
            isSuccess: true,
            data: { list: [{
              series_id: '76002',
              item_id: vids[12],
              current_play_position: 0,
              read_timestamp_ms: 1700000290000,
              series_detail: {
                series_id: '76002',
                series_name: '新网页记录优先剧',
                vid_list: vids,
              },
            }] },
          }),
        };
      }
      return { status: 200, headers: { date: new Date().toUTCString() }, body: '' };
    },
  });
  const res = await r.plugin.accountHistory();
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].episodeId, vids[12]);
  assert.equal(res.items[0].episodeNumber, 13);
  assert.equal(res.items[0].positionMs, 0);
});

test('accountHistory enriches PC list with App progress, drops stale App-only rows, and prefers newer App tuple', async () => {
  const r = await runtime({
    request: async o => {
      if (o.url.includes('/device_register/')) return { status: 200, body: JSON.stringify(fixture) };
      if (o.url.includes('/reading/bookapi/read_progress/list/v1/')) {
        return {
          status: 200,
          body: JSON.stringify({
            code: 0,
            data: {
              video_data: [
                { book_id_str: '71001', item_id: '81004', vid_index: 4, current_play_time: 32000, current_total_time: 60000, read_timestamp_ms: 1700000000000 },
                { book_id_str: '71002', item_id: '82009', vid_index: 9, current_play_time: 15000, current_total_time: 50000, read_timestamp_ms: 1700000005000 },
                { book_id_str: '71003', item_id: '83008', vid_index: 8, current_play_time: 45000, current_total_time: 90000, read_timestamp_ms: 1700000020000 },
              ],
            },
          }),
        };
      }
      if (o.url.includes('/api/pc/watch-history')) {
        return {
          status: 200,
          body: JSON.stringify({
            isSuccess: true,
            data: {
              list: [
                {
                  series_id: '71001',
                  watched_episode: 4,
                  series_detail: { series_name: '测试短剧甲', series_cover: '//img.example.test/a.jpg', episode_cnt: 80 },
                },
                {
                  series_id: '71003',
                  item_id: '83003',
                  watched_episode: 3,
                  current_play_position: 10000,
                  current_total_time: 70000,
                  read_timestamp_ms: 1700000010000,
                  series_detail: { series_name: '测试短剧丙', series_cover: 'http://img.example.test/c.jpg', episode_cnt: 100 },
                },
              ],
            },
          }),
        };
      }
      return { status: 200, headers: { date: new Date().toUTCString() }, body: '' };
    },
  });
  const res = structuredClone(await r.plugin.accountHistory());
  assert.equal(res.items.length, 2, 'deleted App-only 71002 must not reappear');
  assert.deepEqual(res.items[0], {
    seriesId: '71001',
    title: '测试短剧甲',
    cover: 'https://img.example.test/a.jpg',
    episodeId: '81004',
    episodeNumber: 4,
    episodeCount: 80,
    positionMs: 32000,
    durationMs: 60000,
    updatedAtMs: 1700000000000,
  });
  assert.deepEqual(res.items[1], {
    seriesId: '71003',
    title: '测试短剧丙',
    cover: 'https://img.example.test/c.jpg',
    episodeId: '83008',
    episodeNumber: 8,
    episodeCount: 100,
    positionMs: 45000,
    durationMs: 90000,
    updatedAtMs: 1700000020000,
  });
});

test('accountHistory does not splice old App position onto newer Web episode starting at 0ms', async () => {
  const r = await runtime({
    request: async o => {
      if (o.url.includes('/device_register/')) return { status: 200, body: JSON.stringify(fixture) };
      if (o.url.includes('/reading/bookapi/read_progress/list/v1/')) {
        return {
          status: 200,
          body: JSON.stringify({
            code: 0,
            data: {
              video_data: [
                { book_id_str: '72001', item_id: '92002', vid_index: 2, current_play_time: 25000, current_total_time: 55000, read_timestamp_ms: 1700000001000 },
              ],
            },
          }),
        };
      }
      if (o.url.includes('/api/pc/watch-history')) {
        return {
          status: 200,
          body: JSON.stringify({
            data: {
              list: [
                {
                  series_id: '72001',
                  item_id: '92005',
                  watched_episode: 5,
                  current_play_position: 0,
                  read_timestamp_ms: 1700000009000,
                  series_name: '新集零进度剧',
                  cover_url: 'https://img.example.test/z.jpg',
                },
              ],
            },
          }),
        };
      }
      return { status: 200, headers: { date: new Date().toUTCString() }, body: '' };
    },
  });
  const res = await r.plugin.accountHistory();
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].episodeId, '92005');
  assert.equal(res.items[0].episodeNumber, 5);
  assert.equal(res.items[0].positionMs, 0);
  assert.equal(res.items[0].durationMs, 0);
});

test('accountHistory falls back to App video_data metadata when Web returns business error', async () => {
  const r = await runtime({
    request: async o => {
      if (o.url.includes('/device_register/')) return { status: 200, body: JSON.stringify(fixture) };
      if (o.url.includes('/reading/bookapi/read_progress/list/v1/')) {
        return {
          status: 200,
          body: JSON.stringify({
            code: 0,
            data: {
              video_data: [
                {
                  book_id_str: '73001',
                  read_timestamp_ms: 1700000030,
                  video_data: {
                    series_title: '嵌套兜底剧名',
                    series_cover: 'http://img.example.test/v.jpg',
                    vid: '93006',
                    vid_index: 6,
                    episode_cnt: 65,
                    current_play_time: 18000,
                    duration: 48000,
                  },
                },
              ],
            },
          }),
        };
      }
      if (o.url.includes('/api/pc/watch-history')) {
        return {
          status: 200,
          body: JSON.stringify({ code: 401, isSuccess: false, data: { list: [] } }),
        };
      }
      return { status: 200, headers: { date: new Date().toUTCString() }, body: '' };
    },
  });
  const res = structuredClone(await r.plugin.accountHistory());
  assert.equal(res.items.length, 1);
  assert.deepEqual(res.items[0], {
    seriesId: '73001',
    title: '嵌套兜底剧名',
    cover: 'https://img.example.test/v.jpg',
    episodeId: '93006',
    episodeNumber: 6,
    episodeCount: 65,
    positionMs: 18000,
    durationMs: 48000,
    updatedAtMs: 1700000030000,
  });
});

test('accountHistory resolves episodeNumber from series_detail.vid_list and read_timestamp seconds without watched_episode', async () => {
  const vids = Array.from({ length: 50 }, (_, i) => String(950000 + i + 1));
  const r = await runtime({
    request: async o => {
      if (o.url.includes('/device_register/')) return { status: 200, body: JSON.stringify(fixture) };
      if (o.url.includes('/reading/bookapi/read_progress/list/v1/')) {
        return {
          status: 200,
          body: JSON.stringify({
            code: 0,
            data: {
              video_data: [
                // App row omits vid_index, only returns item_id + play time
                { book_id_str: '74001', item_id: vids[35], current_play_time: 18500, current_total_time: 62000, read_timestamp: 1765000800 },
                // App row is newer (ep 47) than web row (ep 40), and omits vid_index
                { book_id_str: '74002', item_id: vids[46], current_play_time: 21000, current_total_time: 65000, read_timestamp: 1765000900 },
                // Clamped case
                { book_id_str: '74003', item_id: vids[49], current_play_time: 5000, current_total_time: 60000, read_timestamp: 1765000700 },
              ],
            },
          }),
        };
      }
      if (o.url.includes('/api/pc/watch-history')) {
        return {
          status: 200,
          body: JSON.stringify({
            isSuccess: true,
            data: {
              items: [
                {
                  series_id: '74001',
                  item_id: vids[35],
                  current_play_position: 18500,
                  read_timestamp: 1765000800,
                  series_detail: { series_id: '74001', series_name: '短剧36集', series_cover: '//img.example.test/36.jpg', episode_cnt: 80, vid_list: vids },
                },
                {
                  series_id: '74002',
                  item_id: vids[39],
                  current_play_position: 9000,
                  read_timestamp: 1765000500,
                  series_detail: { series_id: '74002', series_name: '短剧47集', series_cover: 'https://img.example.test/47.jpg', episode_cnt: 80, vid_list: vids },
                },
                {
                  series_id: '74003',
                  item_id: vids[49],
                  clamped_to_max_episode: true,
                  watched_episode: 66,
                  current_play_position: 5000,
                  read_timestamp: 1765000700,
                  series_detail: { series_id: '74003', series_name: '截断剧', series_cover: 'https://img.example.test/66.jpg', episode_cnt: 50, vid_list: vids },
                },
              ],
            },
          }),
        };
      }
      return { status: 200, headers: { date: new Date().toUTCString() }, body: '' };
    },
  });
  const res = structuredClone(await r.plugin.accountHistory());
  assert.equal(res.items.length, 3);
  assert.equal(res.items[0].episodeNumber, 36);
  assert.equal(res.items[0].updatedAtMs, 1765000800000);
  assert.equal(res.items[0].durationMs, 62000);
  assert.equal(res.items[1].episodeNumber, 47);
  assert.equal(res.items[1].episodeId, vids[46]);
  assert.equal(res.items[1].updatedAtMs, 1765000900000);
  assert.equal(res.items[2].episodeNumber, 66);
  assert.equal(res.items[2].updatedAtMs, 1765000700000);
});

test('accountHistory uses App explicit episode when Web history is clamped to a partial vid_list', async () => {
  const r = await runtime({
    request: async o => {
      if (o.url.includes('/device_register/')) return { status: 200, body: JSON.stringify(fixture) };
      if (o.url.includes('/reading/bookapi/read_progress/list/v1/')) {
        return { status: 200, body: JSON.stringify({ code: 0, data: { video_data: [{
          series_id: '7710217059786837016', vid: '77102190836895119', vid_index: 60,
          last_watch_time: 1796397200, current_play_time: 12000, current_total_time: 60000,
        }] } }) };
      }
      if (o.url.includes('/api/pc/watch-history')) {
        return { status: 200, body: JSON.stringify({ isSuccess: true, data: { list: [{
          series_id: '7710217059786837016', item_id: 'v1_is07rz7bqhJj_3Z3fkzRQpW_JHM',
          read_timestamp: 1796397274, clamped_to_max_episode: true,
          series_detail: { series_id: '7710217059786837016', series_name: '这个家我罩了2',
            episode_cnt: 60, accessible_episode_cnt: 5,
            vid_list: ['v1_1', 'v1_2', 'v1_3', 'v1_4', 'v1_5'] },
        }] } }) };
      }
      return { status: 200, headers: { date: new Date().toUTCString() }, body: '' };
    },
  });
  const res = await r.plugin.accountHistory();
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].title, '这个家我罩了2');
  assert.equal(res.items[0].episodeNumber, 60);
  assert.equal(res.items[0].episodeCount, 60);
  assert.equal(res.items[0].updatedAtMs, 1796397274000);
});
