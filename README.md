# Shot｜破炮塔大戰
即時多人炮塔對戰，採用 Node.js、WebSocket 及 Canvas。

## 啟動
```sh
npm install
npm start
```
預設 port 為 5000；部署平台可指定 `PORT`。健康檢查為 `/healthz`。

## 操作
- 電腦：WASD 或方向鍵移動，滑鼠瞄準、點擊或空白鍵發射，Esc 返回大廳。
- 手機：左搖桿移動、右搖桿拖曳瞄準並放開射擊；兩者可以同時操作。
- 保留原地圖、10 點生命、子彈可反彈兩次、原本的特殊名稱能力及回血機制。新的伺服器以 60Hz 模擬原客戶端設計的子彈移動，並判定命中；前端只負責呈現與預測，不能自行扣血。

## 測試
```sh
npx playwright install chromium
npm test
```
`npm run test:server` 驗證實際 WebSocket 對戰、傷害、重生及特殊能力；
`npm run test:ui` 驗證多裝置尺寸、雙搖桿、桌機操作、多人同步、退出與重進、避免偽造命中事件。
可用 `CHROMIUM_PATH` 指定既有 Chromium 執行檔。
實體 Safari、正式部署、長時間及大規模連線仍需額外測試。

遊戲封面為原創生成素材；各炮塔與戰場在 Canvas 中即時繪製。
