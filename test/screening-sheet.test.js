import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseScreeningSheet} from '../server/screening-sheet.js';

test('reads the vertical screening sheet and ignores empty template values',()=>{
  assert.equal(parseScreeningSheet('Movie,Movie\r\nDate,Date\r\nTime,Time'),null);
  assert.deepEqual(parseScreeningSheet('\uFEFFMovie,"A Film, with ""Quotes"""\r\nDate,19.12.2026\r\nTime,20:30\r\nImage link,https://example.com/poster.jpg\r\nFilm link,https://example.com/film'),{
    title:'A Film, with "Quotes"',date:'2026-12-19',time:'20:30',image:'https://example.com/poster.jpg',url:'https://example.com/film',
  });
  assert.equal(parseScreeningSheet('Movie,Film\nDate,2026-12-19\nFilm link,javascript:alert(1)').url,null);
  assert.throws(()=>parseScreeningSheet('Movie,Film\nDate,2026-02-31'),/Invalid screening date/);
});
