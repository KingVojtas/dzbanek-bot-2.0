import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  accessForRoom,
  memberListCovers,
  mergeOverwrite,
  wasHereBeforeGate,
} from '../src/rooms/rules-gate';

const RULES = 'rules';
const GAMES = ['dayz', 'minecraft'];

describe('accessForRoom', () => {
  it('keeps the rules room public and closes ordinary rooms', () => {
    assert.equal(
      accessForRoom({
        channelId: RULES,
        rulesChannelId: RULES,
        gameChannelIds: GAMES,
        everyoneDeniedView: false,
        memberHasOverwrite: false,
      }),
      'rules',
    );
    assert.equal(
      accessForRoom({
        channelId: 'chat',
        rulesChannelId: RULES,
        gameChannelIds: GAMES,
        everyoneDeniedView: false,
        memberHasOverwrite: false,
      }),
      'members',
    );
    assert.equal(
      accessForRoom({
        channelId: 'chat',
        rulesChannelId: RULES,
        gameChannelIds: GAMES,
        everyoneDeniedView: true,
        memberHasOverwrite: true,
      }),
      'members',
    );
  });

  it('leaves game rooms and rooms that are already hidden alone', () => {
    assert.equal(
      accessForRoom({
        channelId: 'dayz',
        rulesChannelId: RULES,
        gameChannelIds: GAMES,
        everyoneDeniedView: false,
        memberHasOverwrite: false,
      }),
      'unchanged',
    );
    assert.equal(
      accessForRoom({
        channelId: 'mods',
        rulesChannelId: RULES,
        gameChannelIds: GAMES,
        everyoneDeniedView: true,
        memberHasOverwrite: false,
      }),
      'unchanged',
    );
  });
});

describe('wasHereBeforeGate', () => {
  it('keeps people who joined before the gate and waits on later arrivals', () => {
    assert.equal(wasHereBeforeGate(1_000, 2_000), true);
    assert.equal(wasHereBeforeGate(2_000, 2_000), true);
    assert.equal(wasHereBeforeGate(2_001, 2_000), false);
    assert.equal(wasHereBeforeGate(null, 2_000), false);
  });
});

describe('mergeOverwrite', () => {
  it('hides a room without dropping an overwrite that was already there', () => {
    const next = mergeOverwrite(
      [
        { id: 'everyone', type: 0, allow: '2048', deny: '0' },
        { id: 'keep', type: 1, allow: '1024', deny: '0' },
      ],
      'everyone',
      0,
      { ViewChannel: false },
    );
    assert.deepEqual(next, [
      { id: 'keep', type: 1, allow: '1024', deny: '0' },
      { id: 'everyone', type: 0, allow: '2048', deny: '1024' },
    ]);
  });
});

describe('memberListCovers', () => {
  it('accepts a full list and a couple of people of slack, and rejects a short or empty one', () => {
    assert.equal(memberListCovers(10, 10), true);
    assert.equal(memberListCovers(8, 10), true);
    assert.equal(memberListCovers(7, 10), false);
    assert.equal(memberListCovers(0, 10), false);
    assert.equal(memberListCovers(5, 0), true);
    assert.equal(memberListCovers(0, 0), false);
  });
});
