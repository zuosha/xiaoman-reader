# 小满阅读器 DESIGN.md（UI 单一事实源）

改 UI 前先读本文。功能逻辑不动，视觉只走 style.css 的 token 与覆盖层。

## 参考来源（2026-12-30 调研）
- @maxinspo：不要对 AI 说"更高级"，先喂参考库。7 库：affectui.com/mobile（移动组件模式）、transitions.dev（66 个纯 CSS 动效配方）、boardui.com（token 体系/统计密度）、grainient.supply（颗粒渐变质感）、uiarc.dev（动效目录）、horizonx.so（3D/玻璃视觉参考）、bencho.dev（微交互）。
- X 上 AI 做 UI 共识：先参考图/情绪板→拆 DESIGN.md→静态高保真→编排动效→反 AI 味自检；一次只改一个区域；截图回喂迭代。

## 设计语言
- 纸感暖色：纸 #f7f1e3 / 墨 #2b2620 / 唯一强调色陶土红 #a63d2a（深 #8c3222）。
- 禁用：紫蓝渐变、emoji 当图标（存量逐步换）、等高卡片墙、纯黑底。
- 质感：微噪点（SVG feTurbulence，opacity .035）+ 多层柔和阴影 + 玻璃拟态 chrome（blur 18px saturate 1.4）。
- 圆角阶梯：小 10 / 中 16 / 大 22 / 胶囊 999。
- 间距 8pt 基准；UI 字号阶梯 12/13/14/15/17/20/26/30，正文排版不动（用户设置）。

## 动效规范（transitions.dev 配方）
- 主曲线 --ease: cubic-bezier(.22,1,.36,1)；小元素回弹 --spring: cubic-bezier(.34,1.56,.64,1)（仅按钮/书签/开关，页面抽屉禁用弹跳）。
- 时长：微交互 120-200ms，页面/抽屉 250-360ms。
- 高级感=小位移（8-14px）+短时长+blur 淡入，不是大滑动。
- 列表 stagger：每项延迟 35ms 递增，上限 12 项。
- 按钮 :active scale(.96)；封面 hover 上浮 4px+阴影加深（PC）。
- prefers-reduced-motion 时只保留淡入。

## 验收清单（反 AI 味）
- [ ] 无紫蓝渐变、无新增 emoji 图标
- [ ] 强调色只有一个
- [ ] 阴影柔和多层，无生硬描边堆叠
- [ ] 动效统一曲线，无到处乱动
- [ ] 正文区零装饰效果（阅读优先）

## v3（0.1.46，展示馆同款）
暖黑 #101110 + 哑光金铜 #c9a86a 唯一强调色；光晕漂移+颗粒 overlay；毛玻璃 blur20 saturate170+高光边+内高光；弹簧 cubic-bezier(.34,1.45,.64,1)；hero 流光 sheen；书架/统计/云端/PC 深色，阅读正文保留用户主题。参考 ~/workspace/ui-showcase/www/index.html。

## v4（0.1.47，日食昼夜开关）
书架头部右侧日食开关（76×36，手机 68×32）：WebGL 着色器月面/日食光照 + 全屏粒子漩涡（切深色向外扩散、切亮回吸，中心在太阳）。深色=暖黑金铜（默认），浅色 body.light-ui=纸感；阅读正文主题不覆盖。settings.uiTheme 持久化。0.1.48 起开关核心一比一移植 wans 分享源码（着色器/2600星粒子/弹簧/拖拽/悬停，参照 Sergi Zal 原作；画布全屏透明、音效默认关、落定停帧、低端机粒子1300）。
