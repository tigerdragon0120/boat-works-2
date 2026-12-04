export const MEET_FORM_POLICY='V8_RULE_BUY_8_MEET_FORM';
export const HIT_FIRST_12_POLICY='V8_RULE_BUY_9_HIT_FIRST_12';
export const FINAL_TICKET_BUDGET=12;

// Rows must already be in descending joint probability order with a stable
// ticket tie-break. Compare marginal head probabilities over all 120 tickets.
export function competitiveTickets(rows,count){
  const picked=rows.slice(0,count);
  if(rows.length!==120||!picked.length)return picked;
  const totals=new Map();
  for(const row of rows){
    const head=row.ticket[0];
    totals.set(head,(totals.get(head)||0)+row.probability);
  }
  const [leader,runner]=[...totals].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
  if(!runner||runner[1]<=0||runner[1]<leader[1]*.5||picked.some(r=>r.ticket[0]===runner[0]))return picked;
  return [...picked.slice(0,-1),rows.find(r=>r.ticket[0]===runner[0])];
}
