# 非推奨設定のパターン

フレームワークのメジャー更新が PR に含まれるときに、アプリのルートで確かめるパターンをまとめる。`<app-root>` は手順 2 で決めたディレクトリに置き換える。

ここにあるのは元記事に載っていたパターンで、このスキルの作成時に公式ドキュメントとは照合していない。所見として書く前に、公式のアップグレードガイドで現在の内容を確かめ、その URL を Evidence に付ける。

## TypeScript 6.x

- `tsconfig.json` の `baseUrl` は非推奨で、TS 7 で使えなくなる。削除する。削除後、`paths` は tsconfig の場所からの相対で解決される。

```bash
grep -n '"baseUrl"' <app-root>/tsconfig.json
```

## Next.js 16.x

- `middleware.ts` は `proxy.ts` に改名された。
- `cookies()` と `headers()` は await が必要。
- 動的ルートの `params` は Promise として型を付け、await する。
- localhost 以外のホスト名で開発サーバーを使うなら、`next.config.ts` に `allowedDevOrigins` が要る。

```bash
ls <app-root>/middleware.ts <app-root>/src/middleware.ts 2>/dev/null
grep -rn "cookies()" <app-root>/app --include="*.ts*" | grep -v "await cookies()"
grep -rn "headers()" <app-root>/app --include="*.ts*" | grep -v "await headers()"
```

## Python のフレームワーク (FastAPI、Pydantic、SQLAlchemy、Django)

機械的に探せるパターンはまだない。メジャー更新があれば「移行ガイドを人が確認する必要あり」と書き、公式のアップグレードガイドの URL を添える。

## パターンを足すとき

実際の PR で見つけた非推奨設定は、フレームワークとバージョンの見出しを立ててここに書き足す。書くのは、何がどのバージョンで変わるか、探すコマンド、根拠の URL の3つ。
