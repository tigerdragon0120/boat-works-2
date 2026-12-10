import React, {useState} from 'react';
import V8Verification from '@/components/liveV8/V8Verification';
import V9LearningPanel from '@/components/liveV8/V9LearningPanel';
import V8PatternLab from '@/components/liveV7/V8PatternLab';
import V8TheoryLab from '@/components/liveV7/V8TheoryLab';
import {useAuth} from '@/lib/AuthContext';

// V8自身の保存買い目を検証し、V8の詳細台帳は展開時に読み込む。
// V9の実データ学習と類似レース分析は管理者だけに表示する。
export default function Verification() {
  const {user} = useAuth();
  const [showDetails,setShowDetails]=useState(false);
  return (
    <main className="mx-auto w-full max-w-7xl space-y-5 pb-12">
      <header className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
        <p className="text-xs font-bold tracking-widest text-sky-700">BOAT WORKS 2</p>
        <h1 className="mt-1 text-xl font-black text-slate-900 sm:text-2xl">V9 可変点数・回収率検証</h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          V9の点数別・配当別の事後検証と旧V8の保存実績を区別して表示します。
          締切前に保存した予想と、締切後に補完した予想の成績を分けて表示します。
          V9の締切前保存と事後比較を区別し、自動BUYは保留します。
        </p>
      </header>
      <V8Verification />
      {user?.role === 'admin' && <V9LearningPanel />}
      <details className="rounded-2xl border border-slate-200 bg-white p-4" onToggle={event=>setShowDetails(event.currentTarget.open)}>
        <summary className="cursor-pointer font-bold text-slate-700">旧V8の理論別・レース傾向の検証（履歴）</summary>
        {showDetails && <div className="mt-4 space-y-5">
      <V8TheoryLab />
      <V8PatternLab />
        </div>}
      </details>
    </main>
  );
}