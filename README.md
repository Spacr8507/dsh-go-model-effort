# 模型与推理（dsh-go 插件，正式版）

## 2.2 说明

模型目录改走宿主 `llm` 服务的正式接口：`listProviders()` → `listModels(provider)` → `resolveModelInfo(provider, model)` 取 `reasoning.efforts`。这条是引擎源码里确认过的，不再依赖会随版本变化的探测。

## 2.0 说明

按参考插件 DSH-Codex-reasoning-effort-slider 的做法，模型列表改成来自 DSH 自己的 `modelDirectories.directoryFor(sessionId)`，与官方模型选择器同一份数据；切换也调它的 `directory.select()`，拿不到时才退回 `sessionController.selectModel`。界面按草图收成三样：大字档位、滑块（Lower / Higher）、下拉选择模型，其余进度条、诊断文字、状态条都删掉了。


> 1.8.0：不再猜接口名。插件在引擎里跑，就直接把可能挂模型清单的宿主服务（sessionController / llm / models / agentDefaultModel / webController / stateController / agents / plugins / settings 等）逐个枚举成员名，只调读语义的方法，命中哪个用哪个；目录解析同时吃平铺数组、groups、providers 三种形状。
> 1.7.0：删掉「手动指定模型」；按方法清单发现目录不在 sessionController 上，改从它挂的 webController 找模型清单，诊断改成跨服务报告。
> 1.6.0：诊断改成把 sessionController 上的方法名直接列出来（只自动调用读语义的名字，写语义只列名不执行），一次定位到底该调哪个。
> 1.5.0：主题色改成跟随 App（原来写死金色）；删掉「重新读目录」按钮；加了「手动指定模型」，目录拿不到也能直接填 ID 切过去；抽屉里能看到目录失败的具体原因。
> 1.4.0：修了目录解析——新版引擎把模型目录拍平成 `models` 平铺列表（每条带 provider 和 efforts），旧代码只认 `groups` 所以读到了也当空；方法名也补上 `listModels`。
> 1.3.0：模型列表改成抽屉（默认折起，点开才展开切换），多试几种目录接口，并加了「重新读目录」按钮；点当前模型会提示「已经是这个模型了」。
> 1.2.1：模型目录读不到时不再让滑块塌成灰色占位；只有一档时改显示提示，目录退回用会话里已有的选择拼一份。
> 1.2.0：跟着新版视图 v2 重做了外观——金色主题、档位大字、进度条、染色卡片，滑块本体仍是 App 原生控件。

给 DSH Go 的原生面板：模型列表 + 推理等级滑块。界面由 App 自己画，配色、字号、深浅色、圆角全部跟随 App 的个性化设置。

## 它长在哪

| 位置 | 形态 |
|---|---|
| 输入框上方胶囊行 | 「模型」胶囊，和原生模型按钮同一行，一点就开 |
| 输入框上方状态条 | `DeepSeek-V4.1-Flash · HIGH`，点一下同样打开面板 |
| 对话详情页「插件」页签 / 全部功能 | 同一个面板的常驻入口 |

## 它是怎么生效的

不走斜杠命令。插件直接调用宿主的会话控制器：

```js
sessionController.selectModel({ sessionId, provider, model, reasoningEffort })
```

这是 App 原生模型选择器用的同一个接口，会往会话日志写一条 `model/selection` 事件（schema 里带 `reasoningEffort`），所以档位能持久保存、重启后还在。之前的版本用 `/reasoning` 命令，可 DSH 里根本没有这个命令，点了不会报错，只是什么都不发生——这就是「调完没变」的原因。

模型列表和每个模型支持的档位，都从 `sessionController.modelCatalog()` 实时读取，不再手写。没有声明的档位不会出现在滑块上。

## 怎么用

- 点模型行：立即切换，当前行标「使用中」。
- 拖滑块：松手后 250ms 合并提交，直接写进当前会话，**不需要点任何按钮**；文字档位（OFF / LOW / HIGH / MAX…）同步变化。
- 滑块右端的数字是组件自带的索引，改不了文字；档位文字看上面那一行。

## 安装

装在**跑着引擎的那台主机**上（Android 本机引擎自带桥接）。

```sh
dsh plugin --profile web add /你的路径/dsh-go-model-effort
```

或手动放进 profile：目录丢进 `~/.dsh/profiles/web/`，`dependencies` 加 `"dsh-go-model-effort": "file:./dsh-go-model-effort"`，`cordis.patch.yml` 追加本包的 `insert` 段。装完重启引擎。

需要 DSH `0.2.0` 或更新版本（`sessionController` 的 `selectModel` / `modelCatalog` 是这一代接口）。

## 常见问题

- **面板一直显示「正在读取模型…」**：主机上没有 `sessionController`，或引擎版本太旧；看插件详情页「原生界面」一行的报错。
- **切模型没反应**：看引擎日志里 `[model-effort] 切模型失败：…`，通常是该模型不在目录里、或该会话是子代理会话（子代理沿用父会话路由，不允许单独选择）。
- **滑块档位比别人少**：正常，模型只发布它支持的档位（DeepSeek 账号通常是 不思考 / 低 / 高 / 最高）。
- **胶囊行没出现**：胶囊行每插件限 2 个；老 App 可能不认胶囊的 `open` 效果，改用状态条或详情页入口。

## 文件

```
dsh-go-model-effort/
├── package.json        # dshGo 清单：面板、胶囊、状态条
├── cordis.patch.yml    # profile 插件行
├── index.js            # 引擎侧：目录读取、selectModel、视图
└── README.md
```

MIT。