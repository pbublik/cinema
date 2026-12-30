import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseScreeningSheet} from '../server/screening-sheet.js';

test('reads the vertical screening sheet and ignores empty template values',()=>{
  assert.deepEqual(parseScreeningSheet('Movie,Movie\r\nDate,Date\r\nTime,Time'),{screening:null,watchedFilms:[],lastWatched:false,announcement:''});
  assert.deepEqual(parseScreeningSheet('\uFEFFMovie,"A Film, with ""Quotes"""\r\nDate,19.12.2026\r\nTime,20:30\r\nImage link,https://example.com/poster.jpg\r\nFilm link,https://example.com/film').screening,{
    title:'A Film, with "Quotes"',date:'2026-12-19',time:'20:30',image:'https://example.com/poster.jpg',url:'https://example.com/film',
  });
  assert.equal(parseScreeningSheet('Movie,Film\nDate,2026-12-19\nFilm link,javascript:alert(1)').screening.url,null);
  assert.throws(()=>parseScreeningSheet('Movie,Film\nDate,2026-02-31'),/Invalid screening date/);
});

test('reads column J in sheet order and skips spacer rows',()=>{
  const csv='Movie,Next film\nDate,2026-12-19\n,,,,,,,,,"December 16, 2026 — Film, dir. Director"\n,,,,,,,,,\n,,,,,,,,,Older film';
  assert.deepEqual(parseScreeningSheet(csv).watchedFilms,['December 16, 2026 — Film, dir. Director','Older film']);
  assert.equal(parseScreeningSheet('Movie,Film\nDate,2026-12-19\nTime,20:00\nImage link,\n1').lastWatched,true);
  assert.equal(parseScreeningSheet('Movie,Film\nDate,2026-12-19\nTime,20:00\nImage link,\n1\n"News, tonight"').announcement,'News, tonight');
});
