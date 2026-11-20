import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leadText, validate, whatsappUrl } from './lead.ts';

test('a name and one way to reach the buyer are enough', () => {
  assert.deepEqual(validate({ name: 'דנה', contact: '050-1234567', note: '' }), {});
  assert.deepEqual(validate({ name: 'דנה', contact: 'dana@holon.muni.il', note: '' }), {});
});

test('missing or malformed contact is named, not guessed', () => {
  assert.ok(validate({ name: '', contact: '', note: '' }).name);
  assert.ok(validate({ name: 'דנה', contact: '', note: '' }).contact);
  assert.ok(validate({ name: 'דנה', contact: '12345', note: '' }).contact);
  assert.ok(validate({ name: 'דנה', contact: 'dana@', note: '' }).contact);
});

test('the WhatsApp message carries the whole request', () => {
  const text = leadText({ name: 'דנה לוי', contact: '050-1234567', note: 'שקיות אשפה 75×90, 40 קרטונים' });
  assert.match(text, /שם: דנה לוי/);
  assert.match(text, /טלפון: 050-1234567/);
  assert.match(text, /מה צריך: שקיות אשפה 75×90, 40 קרטונים/);
  assert.match(leadText({ name: 'א', contact: 'a@b.co', note: '' }), /אימייל: a@b\.co/);
  assert.ok(decodeURIComponent(whatsappUrl(text)).includes('דנה לוי'));
});
