import assert from 'node:assert/strict';

// Check the entire file. Random hexadecimal IDs may contain words such as “fee”.
export function verifyPrivateCheckIns(text, dates) {
  const lines = text.split('\r\n');
  assert.deepEqual(lines.slice(0, 4), ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Mintea//Calendar//EN', 'CALSCALE:GREGORIAN']);
  assert.deepEqual(lines.slice(-2), ['END:VCALENDAR', '']);
  assert.equal(lines.length, dates.length * 8 + 6);
  const uids = new Set();
  for (const [index, day] of dates.entries()) {
    const start = 4 + 8 * index;
    const event = lines.slice(start, start + 8);
    assert.match(event[1], /^UID:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.match(event[2], /^DTSTAMP:\d{8}T\d{6}Z$/);
    assert.deepEqual(event, [
      'BEGIN:VEVENT', event[1], event[2], 'DTSTART;VALUE=DATE:' + day,
      'SUMMARY:Personal check-in', 'CLASS:PRIVATE', 'TRANSP:TRANSPARENT', 'END:VEVENT',
    ]);
    uids.add(event[1].toLowerCase());
  }
  assert.equal(uids.size, dates.length);
}
