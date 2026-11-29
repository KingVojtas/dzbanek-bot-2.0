import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import type { Track } from '../src/core/types';
import { CompositeTrackSource } from '../src/music/sources';
import {
  YouTubeSource,
  createAudioWorkDir,
  rejectSearchAudio,
  releaseAudioWorkDir,
} from '../src/music/sources/youtube';

const URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

function track(url: string): Track {
  return { title: 'Song', url, durationSec: 19, requestedBy: 'tester' };
}

describe('voice audio stays apart from search', () => {
  it('refuses to open a search as audio', () => {
    assert.throws(() => rejectSearchAudio('ytsearch1:buka dmg'), /does not open audio/);
    assert.throws(() => rejectSearchAudio('  YTSEARCH10:mix '), /does not open audio/);
    assert.doesNotThrow(() => rejectSearchAudio(URL));
  });

  it('gives every download its own directory', () => {
    const first = createAudioWorkDir();
    const second = createAudioWorkDir();
    try {
      assert.notEqual(first, second);
      assert.equal(existsSync(first), true);
      assert.equal(existsSync(second), true);
      releaseAudioWorkDir(join(first, '..'));
      assert.equal(existsSync(first), true);
    } finally {
      releaseAudioWorkDir(first);
      releaseAudioWorkDir(second);
    }
    assert.equal(existsSync(first), false);
    assert.equal(existsSync(second), false);
  });

  it('does not download a search into the player', async () => {
    const calls: string[] = [];
    const open = (url: string) => {
      calls.push(url);
      const audio = new PassThrough();
      audio.on('error', () => {});
      const ready = Promise.resolve();
      return { audio, ready, videoId: Promise.resolve<string | null>(null) };
    };
    const source = new YouTubeSource(undefined, open, () => {});
    source.warm('ytsearch1:buka dmg');
    source.warm('Buka DMG');
    await assert.rejects(() => source.stream(track('ytsearch1:buka dmg')), /does not open audio/);
    assert.deepEqual(calls, []);
  });

  it('a text search does not start audio', () => {
    const source = new CompositeTrackSource();
    source.warm('Buka DMG');
    source.warm('ytsearch1:buka dmg');
  });
});
