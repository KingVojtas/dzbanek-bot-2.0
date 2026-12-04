import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buttonLabel,
  commandLabel,
  spanSeconds,
  speakerDrift,
  voiceStep,
  withSpeaker,
} from '../src/db/ledger-rules';

describe('kitchen ledger', () => {
  it('names a command with its subcommand', () => {
    assert.equal(commandLabel('play', null, null), 'play');
    assert.equal(commandLabel('radio', null, 'dedicate'), 'radio dedicate');
    assert.equal(commandLabel('setup', null, 'status'), 'setup status');
    assert.equal(commandLabel('radio', '', 'stop'), 'radio stop');
  });

  it('keeps a button id short', () => {
    assert.equal(buttonLabel('  game:dayz '), 'game:dayz');
    assert.equal(buttonLabel(''), 'button');
    assert.equal(buttonLabel('x'.repeat(90)).length, 80);
  });

  it('tells a join from a move and a leave', () => {
    assert.equal(voiceStep(null, null), 'stay');
    assert.equal(voiceStep('1', '1'), 'stay');
    assert.equal(voiceStep(null, '1'), 'join');
    assert.equal(voiceStep('1', null), 'leave');
    assert.equal(voiceStep('1', '2'), 'move');
    assert.equal(voiceStep(undefined, ''), 'stay');
  });

  it('marks only the channel Dzbanek is in as the speaker', () => {
    assert.equal(withSpeaker('kitchen', 'kitchen'), true);
    assert.equal(withSpeaker('kitchen', 'sofa'), false);
    assert.equal(withSpeaker(null, 'kitchen'), false);
    assert.equal(withSpeaker('kitchen', null), false);
    assert.equal(speakerDrift(false, 'kitchen', 'kitchen'), true);
    assert.equal(speakerDrift(true, 'kitchen', 'kitchen'), false);
    assert.equal(speakerDrift(true, null, 'kitchen'), true);
  });

  it('counts a closed call and treats a backwards clock as zero', () => {
    const start = '2026-12-04T10:00:00.000Z';
    const end = '2026-12-04T11:30:00.000Z';
    assert.equal(spanSeconds(start, end, Date.parse(end)), 90 * 60);
    assert.equal(spanSeconds(start, null, Date.parse(end)), 90 * 60);
    assert.equal(spanSeconds(end, start, Date.parse(end)), 0);
    assert.equal(spanSeconds('nope', null, Date.now()), 0);
  });
});
