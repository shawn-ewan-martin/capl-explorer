# CAPL Explorer

[English](https://github.com/shawn-ewan-martin/capl-explorer/blob/main/README.md) · **简体中文** · [Deutsch](https://github.com/shawn-ewan-martin/capl-explorer/blob/main/README.de.md)

在 VS Code 中浏览 Vector CANoe 的 CAPL 源码（`.can` 和 `.cin`）。快速定位事件处理器、从调用跳转到定义，或查看工作区内哪些地方用到了某个函数。

[从 Visual Studio Marketplace 安装](https://marketplace.visualstudio.com/items?itemName=shawn-martin.caplexplorer) · 界面支持简体中文、英语和德语

## 功能亮点

- **按用途浏览 CAPL 符号。** 在符号树中定位事件处理器、诊断事件、函数和测试用例。在函数、事件或测试符号上方添加 `/// <分组名>`，即可创建二级分组。
- **跨文件追踪调用。** 在 CAPL 源码及可解析的 Include 中跳转定义、查找所有引用。查询结果在专用面板中按文件归组。
- **快速掌握代码结构。** 用 VS Code 原生大纲和面包屑查看符号层级，在符号树或快速搜索中找回被注释的符号，并查看符号对应的编辑器错误和警告。

## 快速演示

在 VS Code 中打开 [`demo-symbols.can`](media/demo-symbols.can)，即可浏览这个完全虚构的单文件 CAPL 示例。示例用于源码浏览，其中的 Include 路径和环境变量名是 CANoe 配置占位符。

![CAPL 管理器展示虚构单文件示例中有符号的 11 个分类](media/demo-navigation.png)

1. 打开 **CAPL 管理器**并展开符号树，浏览有符号的 11 个分类。第 12 类 **测试控制**为预留项，当前版本没有可归入的符号。下表列出了全部 12 类。
2. 打开 **系统 → Startup → on start**。将光标放到 `demoScale` 上，按 **F12** 跳到同一文件中的定义。
3. 在函数名上按 **Shift+Alt+F12**，查看定义和两处调用。还可以在 CAPL 符号树中搜索被注释的 `demoPreviousScale` 函数。

### VS Code 原生大纲

保持同一个文件打开，在 **资源管理器 → 大纲** 中展开 **变量**，再展开 `DemoSample` 和 `DemoMode`。点击 `DemoActive` 即可跳转到它的声明。

![VS Code 原生大纲展开 DemoSample 的 reading 字段，以及 DemoMode 的 DemoIdle 和 DemoActive 成员](media/demo-outline.png)

## 符号识别与分类

| 分类 | 主要内容 |
| --- | --- |
| Include 文件 | `includes` 块中的 `#include` |
| 变量 | `variables` / `dcl_variables` 块中的变量、`struct`、`enum`（函数树展示顶层变量、`struct` 与 `enum`；VS Code 原生“大纲”分层展开 `struct` 字段与 `enum` 成员，枚举成员同时支持定义与引用导航） |
| 系统 | `on start`、`on preStart`、`on preStop`、`on stopMeasurement`、`on key`、`on timer`、`on msTimer` 等系统事件 |
| 值对象 | `on envVar`、`on signal`、`on sysVar`、`on value_change`、`on value_update` 等值对象事件 |
| CAN | `on message`、`on busOff`、`on errorFrame`、`on errorActive`、`on errorPassive`、`on warningLimit` 及其他未单独归类的 `on` 事件 |
| 诊断 | `on diagRequest`、`on diagRequestSent`、`on diagResponse` |
| 地图窗口 | `OnMapObjectClick` / Map Object 点击事件 |
| 测试支持 | `on testContextCompleted` |
| 函数 | 普通 CAPL 函数，包括多行声明和重载 |
| 测试函数 | `testfunction`，包括 `export testfunction` |
| 测试用例 | `testcase`，包括 `export testcase` |
| 测试控制 | 预留分类（已提供 `caplexplorer.color.testControl` 主题色配置，当前解析器不直接向该分类映射符号） |

函数树会显示符号类型或签名、可选行号和诊断状态。结构体、枚举及变量声明支持多行形式；注释中的可识别 CAPL 代码也会作为禁用符号显示，便于查看历史实现。

## 使用方法

打开 `.can` 或 `.cin` 文件后：

1. 从活动栏打开“CAPL 管理器”视图。
2. 点击分类、注释分组和符号节点浏览当前文件；点击符号后跳转到对应代码并居中显示。
3. 使用视图标题栏的搜索、刷新、设置、全部展开或全部折叠按钮管理函数树；包含二级分组的分类行内还提供“切换分组文件夹展开状态”或“折叠分组文件夹”按钮，用于批量展开或折叠该分类下的分组文件夹。
4. 在 Include 节点上使用“打开 Include 文件”，跳转到相对当前文件或工作区可解析的 Include。

切换 CAPL 文件时，扩展显示对应文件的树，并在有限缓存内恢复各文件的展开与选中状态。通过本扩展的“设置”命令（视图标题栏设置按钮、`Ctrl+Alt+,` / `Cmd+Alt+,` 或命令面板）打开扩展设置时，不会清空当前树。

### 定义与引用导航

- `F12`：转到 CAPL 定义。若存在多个候选定义，会显示候选列表供选择。
- `Shift+Alt+F12`：查找全部 CAPL 引用。结果按文件显示在底部“CAPL 查找结果”视图中（视图标题栏提供清除与重新查询按钮），并包含定义位置。
- `Esc`：取消正在进行的定义或引用检索。

导航支持普通函数、测试函数、测试用例、单标识符事件（如 `OnMapObjectClick`）、全局变量、结构体类型、枚举类型与枚举成员、宏，以及函数和事件处理器内部的参数与局部变量。函数重载会结合实参数量，并在可推断时结合参数类型缩小候选范围。

在工作区内打开文件时，查询范围以所在工作区的 CAPL 文件为基础，并结合 Include 关系；没有工作区时，使用当前文件、可解析的 Include、已打开的 CAPL 文件，并在目录结构满足条件时结合推断出的项目根目录进行检索。若代码或文件集合在查询后发生变化，引用结果会标为“位置已失效”或提示重新查询，避免把旧位置当成当前结果。

## 命令与快捷键

可从命令面板使用以下“CAPL 管理器”命令：

| 命令 | Windows / Linux | macOS | 说明 |
| --- | --- | --- | --- |
| 标记所有函数 | `Ctrl+Alt+M` | `Cmd+Alt+M` | 强制重新解析当前 CAPL 文件并刷新函数树；启用 `caplexplorer.showSymbolMarkers` 时同步显示符号位置标记 |
| 清除标记 | — | — | 清空当前函数树和编辑器标记 |
| 切换自动刷新 | `Ctrl+Alt+A` | `Cmd+Alt+A` | 全局启用或停用编辑、保存触发的自动刷新 |
| 设置 | `Ctrl+Alt+,` | `Cmd+Alt+,` | 打开本扩展设置（保留当前函数树） |
| 转到定义（CAPL） | `F12` | `F12` | 跳转到光标处符号的定义 |
| 查找所有引用（CAPL） | `Shift+Alt+F12` | `Shift+Alt+F12` | 查询光标处符号的定义与引用 |
| 清除 CAPL 查找结果 | — | — | 清空底部“CAPL 查找结果”视图中的结果 |
| 重新查询 CAPL 引用 | — | — | 基于当前结果对应的已解析源码定义重新执行引用查询（无源码定义的 `testWaitFor*` 结果需在代码中重新触发） |
| 搜索 | — | — | 在当前函数树中按名称、分类、类型、已注释状态或行号过滤并跳转 |
| 刷新 | — | — | 手动重新解析当前 CAPL 文件 |
| 全部展开 | — | — | 展开所有顶层分类（保留各分组文件夹当前展开状态） |
| 全部折叠 | — | — | 折叠所有顶层分类及所有分组文件夹 |
| 显示 CAPL 管理器输出 | — | — | 打开按需创建的错误输出通道 |

编辑器右键菜单也提供“转到定义（CAPL）”和“查找所有引用（CAPL）”；含二级分组的分类行内提供“切换分组文件夹展开状态”或“折叠分组文件夹”按钮；定义或引用检索进行中可按 `Esc` 取消（这些上下文/快捷键命令不在命令面板显示）。

## 设置

所有设置均位于 `caplexplorer.*`：

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `caplexplorer.showSymbolMarkers` | `true` | 在编辑器左侧和概览标尺显示一级 CAPL 符号位置 |
| `caplexplorer.showLineNumber` | `true` | 在函数树节点中显示 `L行号` |
| `caplexplorer.showDiagnostics` | `true` | 在符号节点上显示错误/警告颜色及数量徽标，在所属分组和分类上显示状态颜色与圆点标记 |
| `caplexplorer.autoRefresh` | `true` | 在编辑和保存时自动刷新；切换 CAPL 文件仍会显示对应函数树 |
| `caplexplorer.refreshDebounceMs` | `600` | 编辑刷新防抖时间，单位为毫秒；`0` 表示不在编辑时刷新 |
| `caplexplorer.syncTreeWithCursor` | `true` | 光标进入符号范围时，在可见函数树中选中对应节点 |

12 个分类的图标颜色也可通过 `caplexplorer.color.*` 主题颜色项自定义。

## 安装

### 从 VS Code Marketplace 安装

1. 在 VS Code 扩展视图中搜索 **CAPL Explorer**（扩展 ID：`shawn-martin.caplexplorer`）并安装。
2. 或在 VS Code 快速打开（`Ctrl+P` / `Cmd+P`）中运行：

```text
ext install shawn-martin.caplexplorer
```

### 从 VSIX 安装

1. 在 VS Code 扩展视图中打开右上角“更多操作”菜单。
2. 选择“从 VSIX 安装...”。
3. 选择 `caplexplorer-1.3.1.vsix`，安装后按提示重新加载窗口。

扩展要求 VS Code **1.75.0** 或更高版本。

## 开发与构建

本地开发与打包要求 **Node.js 22** 或更高版本：

- `npm ci`：按锁文件安装依赖
- `npm run compile`：编译 TypeScript 到 `out/`
- `npm test`：编译并运行自动化回归测试
- `npm run package`：运行回归测试并打包本地 VSIX

## 已知边界

- 本扩展提供源码级解析和导航，不替代 CANoe CAPL Browser、CAPL 编译器或 ECU / 总线验证。
- CAPL 是上下文相关语言；动态构造、外部数据库符号、内建函数或无法解析的 Include 可能没有本地定义。在无源码定义时，仅 **查找所有引用（`Shift+Alt+F12`）** 支持对 9 个内置 `testWaitFor*` 测试等待函数（`testWaitForAllJoinedEvents`、`testWaitForAnyJoinedEvent`、`testWaitForDiagRequestSent`、`testWaitForDiagResponse`、`testWaitForGenerateKeyFromSeed`、`testWaitForMessage`、`testWaitForSignalInRange`、`testWaitForTextEvent`、`testWaitForTimeout`）按忽略大小写的函数调用检索并标注未找到源码定义；**转到定义（`F12`）** 以及其他内置函数均不返回候选。

## 许可证与声明

本项目采用 **MIT License** 开源，版权归 **Shawn Martin** 所有，完整条款见 [LICENSE](https://github.com/shawn-ewan-martin/capl-explorer/blob/main/LICENSE)。

Vector、CANoe 和 CAPL 为 Vector Informatik GmbH 的商标；本项目为独立开源项目，与其无隶属或背书关系。
