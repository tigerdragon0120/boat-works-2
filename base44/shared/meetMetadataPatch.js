const FIELDS=['grade','series_day','series_total_days','is_final_day','series_start_date','series_end_date'];
const code=value=>String(value??'').padStart(2,'0');

// Only metadata changes are written. Re-observing the same official values
// must not rewrite every race or continually move its updated_date forward.
export function meetMetadataPatch(race,observed){
  const source=observed?.series_metadata_source;
  if(!source||source.provider!=='BOATRACE_OFFICIAL'||source.revision!=='BOAT_MEET_METADATA_1'
    ||source.race_date!==race?.race_date||source.venue_code!==code(race?.venue_code)
    ||!Array.isArray(source.verified_fields))return {};
  const fields=FIELDS.filter(key=>source.verified_fields.includes(key)&&observed[key]!=null);
  if(!fields.length)return {};
  const previous=race.series_metadata_source;
  const sameProof=previous?.provider===source.provider&&previous.revision===source.revision
    &&previous.race_date===source.race_date&&previous.venue_code===source.venue_code
    &&fields.every(key=>previous.verified_fields?.includes(key));
  if(sameProof&&fields.every(key=>race[key]===observed[key]))return {};
  return {...Object.fromEntries(fields.map(key=>[key,observed[key]])),
    series_metadata_source:{...source,verified_fields:fields}};
}
