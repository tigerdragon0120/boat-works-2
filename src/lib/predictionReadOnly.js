// 匿名閲覧(未ログイン)では予想の生成系APIを呼ばない、という判定だけを持つ軽量モジュール。
// App が初回描画で設定するため、予想エンジン(predictionService/predictionEngine)を
// 初回バンドルへ巻き込まないよう、フラグの置き場所だけをここへ分離する。
// 予想ロジック・保存条件・認証判定は一切変更しない。
let predictionReadOnly = false;

export function setPredictionReadOnly(value) {
  predictionReadOnly = !!value;
}

export function isPredictionReadOnly() {
  return predictionReadOnly;
}