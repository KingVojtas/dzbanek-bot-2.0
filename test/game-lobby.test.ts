import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decorateChannelName } from '../src/rooms/channel-name';
import { GAME_ROOMS, gameRoomForButton, lobbyChannelName } from '../src/rooms/game-lobby';

describe('game lobby', () => {
  it('maps each button to the room it opens', () => {
    for (const game of GAME_ROOMS) {
      assert.equal(gameRoomForButton(`game:${game.key}`)?.channelId, game.channelId);
    }
    assert.equal(gameRoomForButton('game:nope'), null);
    assert.equal(gameRoomForButton('music:pause'), null);
    assert.equal(gameRoomForButton('game:robrun')?.label, 'Rob Run');
    assert.equal(decorateChannelName('Rob Run', 'text')?.name, '🏃\u30fbrob-run');
  });

  it('names the locked channel the same way as other rooms', () => {
    assert.equal(lobbyChannelName(), '🎮\u30fbgames');
  });
});
