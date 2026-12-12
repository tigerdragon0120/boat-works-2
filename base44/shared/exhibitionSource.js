// A source is selected as a whole. Measurements from different providers or
// older stored rows are never combined to manufacture a complete exhibition.
import {fetchHtml,parseBeforeInfo,buildUrl} from './boatraceOfficialParser.js';
import {fetchBoatcastExhibitionSource} from './boatcastExhibitionSource.js';
import {parseWeatherEvidence} from './v7WeatherEvidence.js';
import {isSavedExhibitionComplete} from './liveInputPriority.js';

export async function fetchExhibitionSource({race,entries,deadlineMs,skipPrimary=false,skipBackup=false,
  fetchOfficial=fetchHtml,parseOfficial=parseBeforeInfo,fetchBackup=fetchBoatcastExhibitionSource,now=()=>Date.now()}) {
  const budget=Number.isFinite(deadlineMs)?deadlineMs:now()+8000;
  const url=buildUrl('beforeinfo',race.race_date,race.venue_code,race.race_number);
  let primary=null,primaryStatus=null,weatherEvidence=null;
  if(!skipPrimary&&now()<budget){
    const response=await fetchOfficial(url,0,{timeoutMs:4000,deadlineMs:budget});
    primaryStatus=response.status??0;
    if(response.ok){
      const capturedAt=new Date(now()).toISOString(),parsed=parseOfficial(response.html);
      // Reuse the already acquired official page. Weather is an independent
      // observation and must not be reconstructed from older Race fields.
      const weather=parseWeatherEvidence(response.html,'PRE_REFERENCE',race.race_date);
      if(weather.quality!=='REJECTED'&&weather.wind_speed!=null)weatherEvidence={
        parsed:weather,observed_at:capturedAt,source_url:url};
      if(parsed.ok&&Array.isArray(parsed.data?.entries)&&parsed.data.entries.length){
        primary={ok:true,data:parsed.data,complete:isSavedExhibitionComplete(parsed.data.entries,parsed.data.scratched_boats||[]),
          source:{provider:'BOATRACE',url,urls:[url],captured_at:capturedAt},weather_evidence:weatherEvidence};
        if(primary.complete)return {...primary,primary_http_status:primaryStatus};
      }
    }
  }
  // A backup source that already refused access is skipped rather than asked
  // again for every race; its refusal is recorded by the caller.
  if(!skipBackup&&now()<budget){
    const backup=await fetchBackup({race,entries,deadlineMs:budget,timeoutMs:4000,now});
    if(backup.ok)return {...backup,complete:true,primary_http_status:primaryStatus,backup_http_status:200,weather_evidence:weatherEvidence};
    // Preserve genuinely observed partial primary inputs, but never advertise
    // that response as complete or reuse old values to complete its marker.
    if(primary)return {...primary,primary_http_status:primaryStatus,backup_reason:backup.reason,backup_http_status:backup.http_status??null};
    return {ok:false,reason:backup.reason||'EXHIBITION_SOURCE_UNAVAILABLE',
      http_status:backup.http_status??primaryStatus??0,primary_http_status:primaryStatus,backup_http_status:backup.http_status??null};
  }
  const reason=skipBackup?'EXHIBITION_BACKUP_BLOCKED':'SOURCE_TIME_BUDGET';
  return primary?{...primary,primary_http_status:primaryStatus,backup_reason:reason,backup_skipped:skipBackup===true}
    :{ok:false,reason,http_status:primaryStatus??0,primary_http_status:primaryStatus,backup_skipped:skipBackup===true};
}