import { BookOpen, ExternalLink } from "lucide-react";
import { dateText } from "@/lib/venueLabClient";
import VenueLabInsufficient from "./VenueLabInsufficient";

export default function VenueLabFactsPanel({ facts = [], status }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <BookOpen className="h-4 w-4 text-sky-600" />水面・コースの公式情報
      </h2>
      <p className="mt-1 text-[12px] text-slate-500">公式資料に出典と確認日がある項目だけを掲載します。未確認は載せません。</p>

      {status === "PUBLISHED" ? (
        <div className="mt-3 overflow-hidden rounded-xl border border-slate-200">
          <table className="w-full text-left text-[13px]">
            <thead className="bg-slate-50 text-[11px] font-semibold text-slate-500">
              <tr>
                <th className="px-3 py-2">項目</th>
                <th className="px-3 py-2">内容</th>
                <th className="px-3 py-2 whitespace-nowrap">確認日</th>
              </tr>
            </thead>
            <tbody>
              {facts.map((fact, index) => (
                <tr key={`${fact.label}-${index}`} className="border-t border-slate-100 align-top">
                  <td className="px-3 py-2 font-semibold text-slate-700">{fact.label}</td>
                  <td className="px-3 py-2 text-slate-700">
                    {fact.value}
                    {fact.note ? <div className="mt-0.5 text-[11px] text-slate-500">{fact.note}</div> : null}
                    <a href={fact.source_url} target="_blank" rel="noreferrer"
                      className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-sky-600 hover:underline">
                      {fact.source_name || "出典"}<ExternalLink className="h-3 w-3" />
                    </a>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-[12px] text-slate-500">{dateText(fact.confirmed_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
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