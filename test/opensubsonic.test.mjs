import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import * as source from '../index.js';

const md5 = value => createHash('md5').update(value).digest('hex');
const username = 'fixture user';
const password = 'fixture-päss&word';
const apiKey = 'fixture-key&reserved=+';
const song = { id: 'song:/一', title: 'Fixture song', artist: 'Fixture artist',
  artistId: 'artist:/一', album: 'Fixture album', albumId: 'album:/一',
  duration: 42.25, coverArt: 'cover:{size}/图', suffix: 'flac',
  bitRate: 900, samplingRate: 44100, bitDepth: 16 };
const album = { id: song.albumId, name: song.album, artist: song.artist,
  artistId: song.artistId, coverArt: song.coverArt, songCount: 1, song: [song] };
const artist = { id: song.artistId, name: song.artist, album: [album] };
const playlist = { id: 'list:/一', name: 'Fixture playlist', songCount: 1, entry: [song], coverArt: song.coverArt };
const many = item => Array.from({ length: 51 }, (_, i) => ({ ...item, id: `${item.id}:${i}` }));

test('standalone source against the Subsonic HTTP protocol', async t => {
  const previousHost = globalThis.host;
  const previousFetch = globalThis.fetch;
  let settings, state;
  const storage = new Map();
  const calls = [];
  const violations = [];
  globalThis.fetch = (...args) => { calls.push(String(args[0])); return previousFetch(...args); };
  globalThis.host = {
    setting: key => settings[key] ?? '', t: value => value, crypto: { md5 },
    storage: { get: key => storage.get(key), set: (key, value) => storage.set(key, value), remove: key => storage.delete(key) },
  };
  const server = createServer((req, res) => {
    const send = data => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...data } })); };
    try {
      const url = new URL(req.url, 'http://fixture');
      const method = /^\/music\/rest\/(\w+)\.view$/.exec(url.pathname)?.[1];
      assert.ok(method, `unexpected endpoint: ${url.pathname}`);
      const q = url.searchParams;
      assert.equal(q.get('v'), '1.14.0');
      assert.equal(q.get('c'), 'MusicX');
      assert.equal(q.get('f'), 'json');
      if (method === 'getOpenSubsonicExtensions') {
        for (const key of ['u', 'p', 't', 's', 'apiKey']) assert.equal(q.has(key), false);
        if (state.discovery >= 100) { res.writeHead(state.discovery); res.end(); return; }
        if (state.discovery !== undefined) { send({ status: 'failed', error: { code: state.discovery, message: password } }); return; }
        send({ openSubsonicExtensions: state.extensions });
        return;
      }
      if (settings.apiKey) {
        assert.equal(q.get('apiKey'), apiKey);
        for (const key of ['u', 'p', 't', 's']) assert.equal(q.has(key), false);
      } else {
        assert.equal(q.get('u'), username);
        assert.equal(q.has('apiKey'), false);
        if (settings.authMethod === 'password') {
          assert.equal(q.get('p'), `enc:${Buffer.from(password).toString('hex')}`);
          assert.equal(q.has('t'), false);
        } else {
          assert.ok(q.get('s'));
          assert.equal(q.get('t'), md5(password + q.get('s')));
          assert.equal(q.has('p'), false);
        }
      }
      if (state.error) { send({ status: 'failed', error: { code: state.error, message: `secret ${password} ${apiKey}` } }); return; }
      if (state.malformed) { res.end('{broken'); return; }
      switch (method) {
        case 'ping': send({}); break;
        case 'search3': {
          const [field, item] = q.get('songCount') !== '0' ? ['song', song]
            : q.get('albumCount') !== '0' ? ['album', album] : ['artist', artist];
          assert.equal(q.get(`${field}Count`), '51');
          send({ searchResult3: { [field]: (state[field] ?? many(item)).slice(Number(q.get(`${field}Offset`)), Number(q.get(`${field}Offset`)) + 51) } });
          break;
        }
        case 'getAlbum': assert.equal(q.get('id'), album.id); send({ album: state.album ?? album }); break;
        case 'getArtist': assert.equal(q.get('id'), artist.id); send({ artist: state.artist ?? artist }); break;
        case 'getPlaylists': send({ playlists: { playlist: state.playlists ?? [playlist] } }); break;
        case 'getPlaylist': assert.equal(q.get('id'), playlist.id); send({ playlist: state.playlist }); break;
        case 'getStarred2': send({ starred2: { song: state.liked ?? many(song) } }); break;
        case 'getArtists': send({ artists: { index: [{ name: 'F', artist: state.artist ?? many(artist) }] } }); break;
        case 'getAlbumList2':
          assert.ok(['newest', 'alphabeticalByName'].includes(q.get('type')));
          assert.equal(q.get('size'), '51');
          send({ albumList2: { album: (state.albumList ?? many(album)).slice(Number(q.get('offset')), Number(q.get('offset')) + 51) } }); break;
        case 'getSong': assert.equal(q.get('id'), song.id); send({ song }); break;
        case 'getLyricsBySongId': assert.equal(q.get('id'), song.id); send({ lyricsList: { structuredLyrics: [state.lyrics] } }); break;
        case 'getLyrics':
          assert.equal(q.get('artist'), song.artist); assert.equal(q.get('title'), song.title);
          send({ lyrics: { value: 'Legacy lyric' } }); break;
        default: assert.fail(`unexpected method: ${method}`);
      }
    } catch (error) {
      violations.push(error.message);
      res.writeHead(500); res.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/music`;
  const id = raw => `os:${JSON.stringify([base, raw])}`;
  const reset = () => {
    settings = { server: `${base}/rest/`, username, password, apiKey: '', authMethod: 'token' };
    state = { extensions: [{ name: 'apiKeyAuthentication', versions: [1] }, { name: 'songLyrics', versions: [1] }],
      playlist, lyrics: { synced: true, offset: 100, line: [{ start: 2000, value: 'Timed lyric' }, { start: 50, value: 'Intro' }] } };
    calls.length = 0; storage.clear();
  };
  t.after(async () => {
    globalThis.host = previousHost; globalThis.fetch = previousFetch;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    assert.deepEqual(violations, []);
  });
  await t.test('root package is installable without external modules', async () => {
    const manifest = JSON.parse(await readFile(new URL('../plugin.json', import.meta.url)));
    assert.equal(manifest.id, 'opensubsonic');
    assert.equal(manifest.main, 'index.js');
    assert.equal(manifest.repository, 'https://github.com/popomore/mygo-music-opensubsonic');
    assert.equal(manifest.musicxArtworkResolver, true);
    for (const locale of ['en', 'zh-CN']) JSON.parse(await readFile(new URL(`../locales/${locale}.json`, import.meta.url)));
    assert.doesNotMatch(await readFile(new URL('../index.js', import.meta.url), 'utf8'), /\bimport\s|\brequire\s*\(/);
  });
  await t.test('salted token account preserves a server subpath and caches optional capabilities', async () => {
    reset();
    assert.deepEqual(await source.account(), { id: username, name: username });
    await source.account();
    assert.equal(calls.filter(url => url.includes('getOpenSubsonicExtensions')).length, 1);
    source.setSetting(); await source.account();
    assert.equal(calls.filter(url => url.includes('getOpenSubsonicExtensions')).length, 2);
  });
  await t.test('search and library pagination preserve opaque Unicode identifiers and durations', async () => {
    reset();
    for (const kind of ['tracks', 'albums', 'artists']) {
      const first = await source.search({ query: 'fixture', kind });
      assert.equal(first[kind].length, 50); assert.equal(first.more, true);
      const next = await source.search({ query: 'fixture', kind, offset: 50 });
      assert.equal(next[kind].length, 1); assert.equal(next.more, false);
    }
    const found = (await source.search({ query: 'fixture' })).tracks[0];
    assert.equal(found.duration, 42250);
    assert.equal(found.album.id, id(album.id));
    assert.equal(found.artists[0].id, id(artist.id));
    assert.equal((await source.album({ id: id(album.id) })).tracks[0].id, id(song.id));
    assert.equal((await source.artist({ id: id(artist.id) })).albums[0].id, id(album.id));
    assert.equal((await source.browse({ page: 'library' })).playlists.length, 1);
    for (const kind of ['newest', 'albums', 'artists']) {
      const first = await source.browse({ page: `${kind}:0` });
      assert.equal(first.links[0].page, `${kind}:50`);
      assert.equal((await source.browse({ page: first.links[0].page })).links.length, 0);
    }
    assert.equal((await source.liked()).tracks.length, 50);
    assert.equal((await source.liked({ offset: 50 })).more, false);
    assert.deepEqual(await source.search({ query: 'fixture', kind: 'shows' }), { shows: [], more: false });
  });
  await t.test('playlist imports require complete snapshots, including empty playlists', async () => {
    reset();
    assert.equal((await source.search({ query: 'fixture', kind: 'playlists' })).playlists[0].id, id(playlist.id));
    assert.equal((await source.playlist({ id: id(playlist.id) })).tracks.length, 1);
    state.playlist = { ...playlist, songCount: 0, entry: [] };
    assert.deepEqual((await source.playlist({ id: id(playlist.id) })).tracks, []);
    for (const count of [undefined, null, -1, 0.5, 2, 10001]) {
      state.playlist = { ...playlist, songCount: count };
      await assert.rejects(source.playlist({ id: id(playlist.id) }), /playlist is incomplete/);
    }
  });
  await t.test('catalogs skip unrepresentable IDs, preserve byte boundaries and keep raw page offsets', async () => {
    reset();
    const budget = 512 - Buffer.byteLength(id(''));
    const boundary = 'x'.repeat(budget);
    const oversized = ['x'.repeat(budget + 1), '曲'.repeat(Math.floor(budget / 3) + 1), '"'.repeat(budget), 'x'.repeat(513), ''];
    assert.equal(Buffer.byteLength(id(boundary)), 512);
    for (const [kind, field, item] of [['tracks', 'song', song], ['albums', 'album', album], ['artists', 'artist', artist]]) {
      state[field] = [...oversized.map(value => ({ ...item, id: value })), { ...item, id: boundary }, item];
      const result = await source.search({ query: 'fixture', kind });
      assert.deepEqual(result[kind].map(row => row.id), [id(boundary), id(item.id)]);
      assert.ok(result[kind].every(row => Buffer.byteLength(row.id) <= 512));
    }
    state.song = [{ ...song, id: oversized[0] }, ...many(song).slice(0, 50)];
    assert.equal((await source.search({ query: 'fixture' })).tracks.length, 49);
    assert.equal((await source.search({ query: 'fixture' })).more, true);
    assert.deepEqual((await source.search({ query: 'fixture', offset: 50 })).tracks.map(row => row.id), [id(`${song.id}:49`)]);
    state.albumList = [{ ...album, id: oversized[0] }, album];
    state.artist = [{ ...artist, id: oversized[1] }, artist];
    state.playlists = [{ ...playlist, id: oversized[0] }, playlist];
    for (const page of ['albums:0', 'newest:0']) assert.equal((await source.browse({ page })).albums.length, 1);
    assert.equal((await source.browse({ page: 'artists:0' })).artists.length, 1);
    assert.equal((await source.browse({ page: 'library' })).playlists.length, 1);
    assert.equal((await source.search({ query: 'fixture', kind: 'playlists' })).playlists.length, 1);
    state.album = { ...album, song: [{ ...song, id: oversized[0] }, song] };
    assert.equal((await source.album({ id: id(album.id) })).tracks.length, 1);
    state.artist = { ...artist, album: [{ ...album, id: oversized[0] }, album] };
    assert.equal((await source.artist({ id: id(artist.id) })).albums.length, 1);
    state.song = [{ ...song, artistId: oversized[0], albumId: oversized[1], artists: [{ id: oversized[0], name: 'Preserved name' }] }];
    const metadata = (await source.search({ query: 'fixture' })).tracks[0];
    assert.equal(metadata.id, id(song.id));
    assert.deepEqual(metadata.artists, [{ id: '', name: 'Preserved name' }]);
    assert.equal(metadata.album.id, '');
    settings.server = 'not a url';
    await assert.rejects(source.search({ query: 'fixture' }), /valid server URL/);
  });
  await t.test('complete imports reject unrepresentable songs instead of silently omitting them', async () => {
    reset();
    for (const raw of ['x'.repeat(480), '曲'.repeat(180)]) {
      const invalid = { ...song, id: raw };
      state.playlist = { ...playlist, songCount: 2, entry: [song, invalid] };
      state.liked = [song, invalid];
      await assert.rejects(source.playlist({ id: id(playlist.id) }), /invalid item identifier/);
      await assert.rejects(source.liked(), /invalid item identifier/);
    }
  });
  await t.test('API keys require explicit v1 advertisement and omit username/password', async () => {
    reset(); settings.apiKey = apiKey; settings.username = '';
    assert.deepEqual(await source.account(), { id: 'api-key', name: 'API key account' });
    for (const capabilities of [[], [{ name: 'apiKeyAuthentication', versions: [2] }]]) {
      reset(); settings.apiKey = apiKey; state.extensions = capabilities;
      await assert.rejects(source.account(), /does not advertise/);
      assert.equal(calls.length, 1);
      assert.equal(new URL(calls[0]).searchParams.has('apiKey'), false);
    }
  });
  await t.test('legacy discovery errors allow password accounts and lyric fallback, without leaking server errors', async () => {
    for (const code of [10, 40, 401, 403, 70, 404, 405]) {
      reset(); state.discovery = code; settings.authMethod = 'password';
      assert.equal((await source.account()).name, username);
      assert.deepEqual(await source.lyrics({ id: id(song.id) }), { lrc: 'Legacy lyric' });
    }
    reset(); state.error = 40;
    await assert.rejects(source.account(), error => {
      assert.match(error.message, /incorrect/);
      assert.ok(!error.message.includes(password) && !error.message.includes(apiKey));
      return true;
    });
  });
  await t.test('lyrics retain timing offsets and stream caps do not claim measured bitrates', async () => {
    reset();
    assert.deepEqual(await source.lyrics({ id: id(song.id) }), { lines: [{ start: 1900, text: 'Timed lyric' }, { start: 0, text: 'Intro' }] });
    state.lyrics = { synced: false, line: [{ value: 'First' }, { value: 'Second' }] };
    assert.deepEqual(await source.lyrics({ id: id(song.id) }), { lrc: 'First\nSecond' });
    for (const [quality, cap] of [['standard', 128], ['higher', 192], ['high', 320], ['lossless', null], ['hires', null]]) {
      const result = await source.stream({ id: id(song.id), quality });
      const q = new URL(result.url).searchParams;
      assert.equal(q.get('id'), song.id); assert.equal(q.get('format'), cap ? 'mp3' : 'raw');
      assert.equal(q.get('maxBitRate'), cap ? String(cap) : null);
      assert.equal(result.bitRate, cap ? undefined : 900);
      assert.deepEqual(result.headers, { Accept: 'audio/*' });
    }
  });
  await t.test('persisted items reject changed servers before any network request; cover identities stay credential-free', async () => {
    reset();
    const cover = (await source.album({ id: id(album.id) })).tracks[0].imageUrl;
    const q = new URL(cover).searchParams;
    assert.equal(q.get('id'), song.coverArt);
    for (const key of ['u', 'p', 't', 's', 'apiKey']) assert.equal(q.has(key), false);
    const resolved = new URL((await source.artwork({ url: cover })).url);
    assert.equal(resolved.searchParams.get('id'), song.coverArt);
    assert.equal(resolved.searchParams.get('u'), username);
    await assert.rejects(source.artwork({ url: cover.replace('/music/', '/other/') }), /Invalid cover/);
    for (const serverUrl of [base.replace('127.0.0.1', 'localhost'), base.replace('/music', '/other')]) {
      settings.server = serverUrl; settings.apiKey = apiKey; source.setSetting();
      const count = calls.length;
      for (const operation of [source.stream({ id: id(song.id) }), source.lyrics({ id: id(song.id) }), source.album({ id: id(album.id) }), source.artist({ id: id(artist.id) }), source.playlist({ id: id(playlist.id) })]) {
        await assert.rejects(operation, /different server/);
      }
      assert.equal(calls.length, count);
    }
  });
  await t.test('malformed responses and unsafe configuration produce bounded errors', async () => {
    reset(); state.malformed = true;
    await assert.rejects(source.account(), /invalid Subsonic response/);
    for (const serverUrl of ['file:///etc/passwd', 'https://user:pass@example.com', 'https://example.com?secret=1', 'not a url']) {
      reset(); settings.server = serverUrl;
      await assert.rejects(source.account(), /valid server URL/);
      assert.equal(calls.length, 0);
    }
    reset();
    await assert.rejects(source.search({ query: 'x', offset: -1 }), /Invalid page offset/);
    assert.equal(calls.length, 0);
  });
});
