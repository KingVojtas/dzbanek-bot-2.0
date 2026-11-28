import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { KITCHEN_LADDER, kitchenRoleForStay } from '../src/greetings/tenure';

const DAY = 24 * 60 * 60 * 1000;

describe('kitchenRoleForStay', () => {
  it('starts at Nováček and steps up on the day each threshold is reached', () => {
    assert.equal(kitchenRoleForStay(0).name, 'Nováček');
    assert.equal(kitchenRoleForStay(DAY - 1).name, 'Nováček');
    assert.equal(kitchenRoleForStay(DAY).name, 'Host');
    assert.equal(kitchenRoleForStay(7 * DAY - 1).name, 'Host');
    assert.equal(kitchenRoleForStay(7 * DAY).name, 'Štamgast');
    assert.equal(kitchenRoleForStay(30 * DAY - 1).name, 'Štamgast');
    assert.equal(kitchenRoleForStay(30 * DAY).name, 'Kuchtík');
    assert.equal(kitchenRoleForStay(90 * DAY - 1).name, 'Kuchtík');
    assert.equal(kitchenRoleForStay(90 * DAY).name, 'Kuchař');
    assert.equal(kitchenRoleForStay(180 * DAY - 1).name, 'Kuchař');
    assert.equal(kitchenRoleForStay(180 * DAY).name, 'Šéfkuchař');
    assert.equal(kitchenRoleForStay(365 * DAY - 1).name, 'Šéfkuchař');
    assert.equal(kitchenRoleForStay(365 * DAY).name, 'Mistr kuchyně');
    assert.equal(kitchenRoleForStay(2 * 365 * DAY - 1).name, 'Mistr kuchyně');
    assert.equal(kitchenRoleForStay(2 * 365 * DAY).name, 'Strážce trouby');
    assert.equal(kitchenRoleForStay(4 * 365 * DAY - 1).name, 'Strážce trouby');
    assert.equal(kitchenRoleForStay(4 * 365 * DAY).name, 'Duše kuchyně');
    assert.equal(kitchenRoleForStay(5 * 365 * DAY).name, 'Duše kuchyně');
  });

  it('keeps a clock skew on the first role', () => {
    assert.equal(kitchenRoleForStay(-DAY).name, 'Nováček');
    assert.equal(kitchenRoleForStay(Number.NaN).id, KITCHEN_LADDER[0].id);
  });

  it('uses the role ids from the kitchen server', () => {
    assert.deepEqual(
      KITCHEN_LADDER.map((step) => step.id),
      [
        '1573797666889142272',
        '1573797739899260948',
        '1573797809604395108',
        '1573797865162145973',
        '1573797906811719900',
        null,
        null,
        '1573797957948412074',
        null,
      ],
    );
  });
});
