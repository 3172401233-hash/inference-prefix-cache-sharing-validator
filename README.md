# inference-prefix-cache-sharing-validator
验证前缀缓存共享、租户隔离和失效

## 背景

多个租户共享相同系统前缀时，KV 缓存块（按前缀摘要索引）会被复用。若某租户修改模板后仍引用旧的共享前缀，模型输出会混入另一租户的上下文。本项目在纯元数据层面仿真前缀缓存的共享与失效语义，验证三条约束：

- 租户隔离：缓存块按 `(tenantId, modelVersion)` 归属，跨租户命中判定为错误共享并触发写时复制；
- 模型版本一致：同一租户切换模型版本后，旧版本块不可复用；
- 最长公共前缀：每次请求沿摘要链匹配最长有效前缀，首个失配点即回退起点。

模板变更（`templateUpdate`）会从指定摘要起沿链失效该租户的全部后继块；失效后仍引用旧摘要的请求被标记为 `stale-prefix`。

## 输入

场景文件（JSON）包含有序事件序列，见 `examples/scenario.json`：

- `register`：注册前缀链（租户、模型版本、前缀摘要数组、可选引用计数）；
- `request`：一次推理请求（租户、模型版本、前缀摘要数组）；
- `templateUpdate`：模板更新，从 `fromDigest` 起失效；
- `release`：释放前缀引用计数。

## 输出

每个请求输出：可用缓存块数（`matchedBlocks`）、错误共享（`erroneousShares`，含 `tenant-conflict` / `model-mismatch` / `stale-prefix`）、需复制块（`copiedBlocks`）与回退范围（`fallbackFrom` / `fallbackRange`）；末尾附汇总统计。

## 运行

```sh
node --test          # 运行测试（Node.js 24.16.0）
npm run demo         # 运行示例场景并输出报告
node src/cli.js <scenario.json>
```

测试覆盖：租户冲突、模型切换、前缀更新（模板失效）、最长公共前缀、引用计数与跨租户失效隔离。

## 不访问 GPU

本项目不访问 GPU：不加载 CUDA/ROCm 驱动，不分配显存，不执行任何张量计算。缓存块仅以摘要字符串与引用计数等元数据在 CPU 内存中模拟，用于验证共享与失效策略的正确性，可安全在无 GPU 环境运行。
