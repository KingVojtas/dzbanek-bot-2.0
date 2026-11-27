import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { playlistTracksFromEmbedHtml } from '../src/music/sources/spotify';

function embedPage(tracks: unknown[], type = 'playlist'): string {
  const json = JSON.stringify({
    props: { pageProps: { state: { data: { entity: { type, trackList: tracks } } } } },
  });
  return `<html><script id="__NEXT_DATA__" type="application/json">${json}</script></html>`;
}

describe('playlistTracksFromEmbedHtml', () => {
  it('reads title, artist, duration, and track id in list order', () => {
    const tracks = playlistTracksFromEmbedHtml(
      embedPage([
        {
          uri: 'spotify:track:aaa',
          title: 'Babydoll',
          subtitle: 'Jamie Miller',
          duration: 178822,
        },
        {
          uri: 'spotify:track:bbb',
          title: 'BbY WOW',
          subtitle: 'KAROL G, Judeline',
          duration: 225000,
        },
      ]),
    );
    assert.deepEqual(
      tracks.map((track) => ({
        id: track.id,
        name: track.name,
        artist: track.artists[0]?.name,
        duration_ms: track.duration_ms,
      })),
      [
        { id: 'aaa', name: 'Babydoll', artist: 'Jamie Miller', duration_ms: 178822 },
        { id: 'bbb', name: 'BbY WOW', artist: 'KAROL G, Judeline', duration_ms: 225000 },
      ],
    );
    assert.equal(tracks[0]?.external_urls?.spotify, 'https://open.spotify.com/track/aaa');
  });

  it('skips episodes and rows without a title', () => {
    const tracks = playlistTracksFromEmbedHtml(
      embedPage([
        { uri: 'spotify:episode:eee', title: 'A show', subtitle: 'Host', duration: 60000 },
        { uri: 'spotify:track:aaa', title: '   ', subtitle: 'Someone', duration: 1000 },
        { uri: 'spotify:track:ccc', title: 'Real song', duration: 0 },
      ]),
    );
    assert.deepEqual(
      tracks.map((track) => track.name),
      ['Real song'],
    );
    assert.equal(tracks[0]?.artists.length, 0);
    assert.equal(tracks[0]?.duration_ms, 0);
  });

  it('keeps the first 50 tracks', () => {
    const rows = Array.from({ length: 60 }, (_, index) => ({
      uri: `spotify:track:${index}`,
      title: `Song ${index}`,
      subtitle: 'Artist',
      duration: 180000,
    }));
    const tracks = playlistTracksFromEmbedHtml(embedPage(rows));
    assert.equal(tracks.length, 50);
    assert.equal(tracks[0]?.name, 'Song 0');
    assert.equal(tracks[49]?.name, 'Song 49');
  });

  it('returns nothing when the page has no playlist list', () => {
    assert.deepEqual(playlistTracksFromEmbedHtml('<html></html>'), []);
    assert.deepEqual(playlistTracksFromEmbedHtml(embedPage([], 'album')), []);
    assert.deepEqual(
      playlistTracksFromEmbedHtml(
        '<script id="__NEXT_DATA__" type="application/json">{not json</script>',
      ),
      [],
    );
  });
});
