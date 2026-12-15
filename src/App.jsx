import { lazy } from "react";
import { Toaster } from "@/components/ui/toaster"
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClientInstance } from '@/lib/query-client'
import { BrowserRouter as Router, Route, Routes, Navigate } from 'react-router-dom';
import PageNotFound from './lib/PageNotFound';
import { AuthProvider, useAuth } from '@/lib/AuthContext';
import UserNotRegisteredError from '@/components/UserNotRegisteredError';
import ScrollToTop from './components/ScrollToTop';
import ProtectedRoute from '@/components/ProtectedRoute';
import AdminRoute from '@/components/AdminRoute';
import Login from '@/pages/Login';
import Register from '@/pages/Register';
import ForgotPassword from '@/pages/ForgotPassword';
import ResetPassword from '@/pages/ResetPassword';
import Layout from '@/components/Layout';
import Home from '@/pages/Home';
// 初回はトップ(レース一覧)と共通シェルを優先し、その他の画面は開いたときだけ読み込む。
// ルート・権限ガード・匿名閲覧の範囲は従来どおり変更しない。
const Venue = lazy(() => import('@/pages/Venue'));
const RaceDetail = lazy(() => import('@/pages/RaceDetail'));
const Verification = lazy(() => import('@/pages/Verification'));
const Admin = lazy(() => import('@/pages/Admin'));
const Database = lazy(() => import('@/pages/Database'));
const RacerDetail = lazy(() => import('@/pages/RacerDetail'));
const BuyAlerts = lazy(() => import('@/pages/BuyAlerts'));
const VenueLab = lazy(() => import('@/pages/VenueLab'));
const VenueLabDetail = lazy(() => import('@/pages/VenueLabDetail'));
const RacerLab = lazy(() => import('@/pages/RacerLab'));
const RacerLabDetail = lazy(() => import('@/pages/RacerLabDetail'));
const MotorLab = lazy(() => import('@/pages/MotorLab'));
const MotorLabVenue = lazy(() => import('@/pages/MotorLabVenue'));
const MotorLabDetail = lazy(() => import('@/pages/MotorLabDetail'));
const AiResearchLab = lazy(() => import('@/pages/AiResearchLab'));
// 匿名判定のフラグだけを持つ軽量モジュール(予想エンジンを初回バンドルへ含めない)。
import { setPredictionReadOnly } from '@/lib/predictionReadOnly';

const AuthenticatedApp = () => {
  const { isLoadingAuth, isLoadingPublicSettings, authError, navigateToLogin, isAuthenticated } = useAuth();

  // 未ログイン(匿名)は保存済み予想の閲覧のみ。予想生成・保存の呼び出しを止める。
  // 子画面のeffectより先に確定させるため、描画中に設定する。
  setPredictionReadOnly(!isAuthenticated);

  // Show loading spinner while checking app public settings or auth
  if (isLoadingPublicSettings || isLoadingAuth) {
    return (
      <div className="fixed inset-0 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
      </div>
    );
  }

  // Handle authentication errors
  if (authError) {
    if (authError.type === 'user_not_registered') {
      return <UserNotRegisteredError />;
    } else if (authError.type === 'auth_required') {
      // Redirect to login automatically
      navigateToLogin();
      return null;
    }
  }

  // Render the main app
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      {/* 匿名閲覧可: レース一覧・V8アラート・開催場・レース詳細(保存済み予想の閲覧のみ) */}
      <Route element={<Layout />}>
        <Route path="/" element={<Home />} />
        <Route path="/alerts" element={<BuyAlerts />} />
        <Route path="/venue/:code" element={<Venue />} />
        <Route path="/race/:id" element={<RaceDetail />} />
        {/* 24場研究室: 予想とは独立した観戦用の実データ百科事典(匿名閲覧可) */}
        <Route path="/lab" element={<VenueLab />} />
        <Route path="/lab/:code" element={<VenueLabDetail />} />
        {/* 選手研究室: 確定情報だけを扱う観戦用の百科事典(匿名閲覧可) */}
        <Route path="/racer-lab" element={<RacerLab />} />
        <Route path="/racer-lab/:reg" element={<RacerLabDetail />} />
        {/* モーター研究室: 出走表と確定結果から作る開催内モーター百科事典(匿名閲覧可) */}
        <Route path="/motor-lab" element={<MotorLab />} />
        <Route path="/motor-lab/:code" element={<MotorLabVenue />} />
        <Route path="/motor-lab/:code/:motor" element={<MotorLabDetail />} />
        {/* AIデータ研究室: 前日の確定データから作る日次研究レポート(匿名閲覧可) */}
        <Route path="/ai-lab" element={<AiResearchLab />} />
        <Route path="/ai-lab/:date" element={<AiResearchLab />} />
      </Route>
      <Route element={<ProtectedRoute unauthenticatedElement={<Navigate to="/login" replace />} />}>
        <Route element={<Layout />}>
          <Route path="/verify" element={<Verification />} />
          <Route path="/racer/:reg" element={<RacerDetail />} />
        </Route>
      </Route>
      {/* 管理者専用: 一般ユーザー・匿名ユーザーは直接URLでも拒否 */}
      <Route element={<AdminRoute />}>
        <Route element={<Layout />}>
          <Route path="/database" element={<Database />} />
          <Route path="/admin" element={<Admin />} />
        </Route>
      </Route>
      <Route path="*" element={<PageNotFound />} />
    </Routes>
  );
};


function App() {

  return (
    <AuthProvider>
      <QueryClientProvider client={queryClientInstance}>
        <Router>
          <ScrollToTop />
          <AuthenticatedApp />
        </Router>
        <Toaster />
      </QueryClientProvider>
    </AuthProvider>
  )
}

export default App