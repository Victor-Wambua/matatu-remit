# Lighthouse (mobile), local

http://localhost:4317/, three runs. Lighthouse's own mobile profile (simulated Slow 4G, 4x CPU slowdown). Lab numbers, not field data.

| Run | Performance | Accessibility | Best practices | SEO | LCP   | CLS | TBT    | Transfer |
| --- | ----------- | ------------- | -------------- | --- | ----- | --- | ------ | -------- |
| 1   | 89          | 100           | 100            | 100 | 0.8 s | 0   | 150 ms | 427 KiB  |
| 2   | 100         | 100           | 100            | 100 | 1.4 s | 0   | 10 ms  | 427 KiB  |
| 3   | 100         | 100           | 100            | 100 | 1.5 s | 0   | 10 ms  | 427 KiB  |
