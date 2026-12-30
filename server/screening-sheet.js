function sheetFields(csv){
  const fields=new Map();
  const watchedFilms=[];
  let row=[];
  let rowNumber=0;
  let lastWatched=false;
  let announcement='';
  const cells=csv.replace(/^\uFEFF/,'').matchAll(/(?:"((?:[^"]|"")*)"|([^,\r\n]*))(,|\r?\n|\r|$)/g);
  for(const [,quoted,plain,delimiter] of cells){
    row.push((quoted?.replaceAll('""','"')??plain).trim());
    if(delimiter===',')continue;
    rowNumber++;
    if(rowNumber===5)lastWatched=row[0]==='1';
    if(rowNumber===6)announcement=row[0].replace(/\s+/g,' ');
    const [label,value]=row;
    if(label&&value&&label.toLowerCase()!==value.toLowerCase())fields.set(label.toLowerCase(),value);
    if(row[9])watchedFilms.push(row[9]);
    row=[];
  }
  return {fields,watchedFilms,lastWatched,announcement};
}

function httpsLink(value){
  if(!value)return null;
  try{
    const url=new URL(value);
    return url.protocol==='https:'&&!url.username&&!url.password?url.href:null;
  }catch{return null;}
}

export function parseScreeningSheet(csv){
  const {fields,watchedFilms,lastWatched,announcement}=sheetFields(csv);
  const title=fields.get('movie');
  if(!title)return {screening:null,watchedFilms,lastWatched,announcement};
  const rawDate=fields.get('date')??'';
  const date=rawDate.replace(/^(\d{2})\.(\d{2})\.(\d{4})$/,'$3-$2-$1');
  const day=new Date(date);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==date){
    throw new Error('Invalid screening date in Google Sheets.');
  }
  const screening={title,date,time:fields.get('time'),image:httpsLink(fields.get('image link')),url:httpsLink(fields.get('film link'))};
  return {screening,watchedFilms,lastWatched,announcement};
}

export function createScreeningFeed(sheetId){
  if(!sheetId)return null;
  if(!/^[a-zA-Z0-9_-]+$/.test(sheetId))throw new Error('SCHEDULE_SHEET_ID must be a Google Sheets document ID.');
  const url=`https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=0`;
  let current,expires=0,pending;
  return function getScreening(){
    if(Date.now()<expires)return current;
    pending??=fetch(url,{signal:AbortSignal.timeout(6000)}).then(async response=>{
      if(!response.ok||!response.headers.get('content-type')?.includes('text/csv'))throw new Error('Google Sheets is unavailable.');
      current=parseScreeningSheet(await response.text());
      expires=Date.now()+60000;
      return current;
    }).catch(error=>{
      if(current===undefined)throw error;
      expires=Date.now()+15000;
      return current;
    }).finally(()=>{pending=null;});
    return pending;
  };
}
