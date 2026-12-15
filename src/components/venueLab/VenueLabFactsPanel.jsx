import { BookOpen, ExternalLink } from "lucide-react";
import { dateText } from "@/lib/venueLabClient";
import VenueLabInsufficient from "./VenueLabInsufficient";

const SECTIONS = [
  { key: "LOCATION", title: "所在地・連絡先" },
  { key: "ACCESS", title: "アクセス・公式サイト" },
  { key: "GUIDE", title: "観戦ガイド（見どころ・水面）" },
  { key: "WATER", title: "水質・干満差" },
  { key: "COURSE", title: "コース・レコード・水面図" },
  { key: "FACILITY", title: "施設・モーター" },
  { key: "ENVIRONMENT", title: "気象特性" },
];

const linkOf = (fact) => {
  const data = fact.data || {};
  if (fact.label === "公式水面図") return data.image_url || null;
  if (data.site_url) return data.site_url;
  if (Array.isArray(data.urls) && data.urls.length) return data.urls[0];
  return null;
};

const FactValue = ({ fact }) => {
  const href = linkOf(fact);
  const text = fact.label === "公式水面図" ? "公式の水面図を開く" : fact.value;
  if (!href) return <span className="break-words text-slate-800">{fact.value}</span>;
  return (
    <a href={href} target="_blank" rel="noreferrer"
      className="inline-flex items-start gap-1 break-all font-semibold text-sky-700 hover:underline">
      {text}<ExternalLink className="mt-0.5 h-3 w-3 shrink-0" />
    </a>
  );
};

export default function VenueLabFactsPanel({ facts = [], status }) {
  const basic = facts.filter((fact) => fact.category !== "OFFICIAL_STAT");
  const grouped = SECTIONS
    .map((section) => ({ ...section, rows: basic.filter((fact) => fact.category === section.key) }))
    .filter((section) => section.rows.length);
  const others = basic.filter((fact) => !SECTIONS.some((section) => section.key === fact.category));

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <BookOpen className="h-4 w-4 text-sky-600" />公式情報（一次資料）
      </h2>
      <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
        公式サイトで確認できた項目だけを掲載します。各項目に出典と確認日を付け、推測・伝聞は載せません。
      </p>

      {grouped.length || others.length ? (
        <div className="mt-3 space-y-3">
          {[...grouped, ...(others.length ? [{ key: "OTHER", title: "その他", rows: others }] : [])].map((section) => (
            <div key={section.key} className="overflow-hidden rounded-xl border border-slate-200">
              <div className="bg-slate-50 px-3 py-1.5 text-[11px] font-bold text-slate-500">{section.title}</div>
              <dl className="divide-y divide-slate-100">
                {section.rows.map((fact, index) => (
                  <div key={`${fact.label}-${index}`} className="grid gap-1 px-3 py-2 sm:grid-cols-[130px_1fr] sm:gap-3">
                    <dt className="text-[12px] font-semibold text-slate-600">{fact.label}</dt>
                    <dd className="text-[13px] leading-relaxed">
                      <FactValue fact={fact} />
                      {fact.note ? <div className="mt-0.5 text-[11px] text-slate-500">{fact.note}</div> : null}
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                        <a href={fact.source_url} target="_blank" rel="noreferrer"
                          className="inline-flex items-center gap-1 font-semibold text-sky-600 hover:underline">
                          {fact.source_name || "出典"}<ExternalLink className="h-3 w-3" />
                        </a>
                        <span>確認日 {dateText(fact.confirmed_at)}</span>
                      </div>
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-3">
          <VenueLabInsufficient title="公式情報は未登録です">
            出典URLと確認日が揃った公式資料のみ登録できます。推測や伝聞では埋めません。
          </VenueLabInsufficient>
        </div>
      )}
    </section>
  );
}