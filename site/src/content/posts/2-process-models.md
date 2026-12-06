---
title: 第2章 过程模型
description: 本章讲解软件生命周期与软件过程概念，介绍 CMMI 过程改进标准，对比瀑布、V 模型、原型、螺旋、协同、增量、RAD、喷泉等传统过程模型，并讲解敏捷开发宣言、原则以及主流敏捷开发方法。
pubDate: 2026-12-03
categories: [软件工程理论与实践]
tags: [软件工程, 过程模型]
draft: false
updatedDate: 2026-12-06
---

# 一、软件生命周期

软件生命周期划分为**软件定义、软件开发、软件维护**三大时期：
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203151317026.png)

1. **软件定义时期**：确定项目总目标、可行性研究、需求分析、估算资源成本、制定进度计划。包含可行性研究与计划、需求分析定义阶段。
2. **软件开发时期**：实现已定义软件；分为概要设计、详细设计、编码单元测试、综合测试。前两者属于系统设计，后两者属于系统实现。
3. **软件维护时期**：软件交付后的升级维护。维护分为四类：
    - 改正性维护：修正运行发现的错误
    - 适应性维护：适配软硬件环境变化
    - 完善性维护：增加、增强软件功能

> 统计表明，**维护占软件生命周期成本占比最高**。

完整生命周期阶段：可行性研究与计划 → 需求分析定义 → 软件设计（概要+详细）→编码实现 →测试（单元、集成、确认测试）→运行维护。

# 二、软件过程与过程框架

1. **软件过程**：生产软件的一系列活动，贯穿整个开发周期。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203151608374.png)

2. **通用框架活动**：**沟通、策划、建模、构建、部署**
    - 建模：需求分析、设计
    - 构建：代码生成、测试
3. **过程流**分为：线性过程流、迭代过程流、演化过程流、并行过程流。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203151702378.png)

4. **过程评估与改进**
    - CMM/CMMI（能力成熟度模型/集成）：卡内基梅隆SEI开发，用于软件过程评估改进。
    - CMMI分为5级：已执行级、已管理级、已定义级、已定量管理级、已优化级。
    - 其他标准：SPICE（ISO/IEC15504）、ISO9001:2000。

# 三、传统通用过程模型

## 1.瀑布模型

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203151851524.png)

阶段顺序执行，阶段强依赖，重视文档与评审。

- ✅优点：阶段目标清晰、便于计划预算、强制规范化开发、设置阶段评审。
- ❌缺点：灵活性差，难以应对需求变更；前期错误逐级放大；修改代价高；规模增大时项目成功率下降。

## 2.V模型

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203152349290.png)

是瀑布模型的变体，将测试活动和开发阶段一一对应。开发阶段与测试阶段成对匹配：需求分析对应系统测试；概要设计对应集成测试；详细设计对应单元测试。强调测试不是编码后的后置工作，应当和开发同步规划。
 
- ✅优点：测试计划尽早开展；便于验证各个阶段产出。
​
- ❌缺点：继承瀑布模型的弱点，需求变更适应性差。
## 3.原型模型（演化模型）

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203151940531.png)

快速构建原型，迭代获取用户真实需求。

- ✅优点：充分和用户交流，澄清模糊需求；风险低，适配需求变化。
- ❌缺点：容易主次不分；原型约束创新；资源文档管理困难。

## 4.螺旋模型

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203152015866.png)

结合瀑布+原型，**核心是风险分析**，适合大型复杂系统。

- ✅优点：支持需求动态变化，便于调整管理决策，降低风险，支持多种开发范式。
- ❌缺点：迭代过多会提升成本；需要团队具备丰富风险评估经验。

## 5.协同模型（并发开发模型，演化模型）

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203152417674.png)

允许多个活动并行开展，适合多团队协作开发，尤其对C/S架构项目效果突出。
 
- ✅优点：适用于各类软件开发，多团队协同效果好；可以随时查看项目开发状态。
​
- ❌缺点：对团队沟通协调要求高；项目管理复杂度上升。
## 6.增量模型

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203152043134.png)

融合瀑布线性序列和迭代原型特征，分批次交付可运行增量版本。适合需要快速交付部分功能的场景。

- ✅优点：人力分配灵活；可以提前交付核心功能；早期获得回报，风险可控，易维护。
- ❌缺点：需要开放式软件架构；容易退化为边做边改，失去过程控制。

## 7.RAD模型

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203152112489.png)

快速应用开发，线性模型高速变种，基于构件复用，追求极短开发周期。

## 8.其他模型

- 基于构件开发：侧重软件复用
- 形式化方法：数学化描述需求
- 面向方面AOSD
- 统一过程UP：**用例驱动、架构为核心、迭代增量**
  ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203152547725.png)

- 喷泉模型：面向对象，阶段重叠交叉，支持增量开发、部件复用，可维护性好。
  ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203152518052.png)


# 四、敏捷开发

## 1.瀑布模型的缺陷

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203152657169.png)

维护成本高、团队压抑、很难应对需求变更，客户满意度差。

## 2.敏捷宣言

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203152741246.png)

四点核心价值观：

1. 个人和交互 高于 过程和工具
2. 可运行软件 高于 完备的文档
3. 客户合作 高于 合同谈判
4. 响应变化 高于 遵循计划

> 右边内容并非没有价值，只是左边优先级更高。

## 3.敏捷开发定义

以人为核心、迭代、循序渐进的开发方法，快速增量交付软件，高效响应变更，加强各方沟通，吸纳客户参与项目。

## 4.敏捷12条原则

**核心：**
1. 尽早持续交付软件
2. 欢迎后期需求变更
3. 频繁交付可用软件
4. 业务人员与开发者日常协作
5. 信任激励团队
6. 面对面沟通
7. 可运行软件是衡量进度标准
8. 可持续开发
9. 关注技术设计
10. 简化
11. 自组织团队
12. 定期复盘调整工作方式

## 5.关键概念：技术债务

为短期目标做出技术妥协，遗留架构、代码缺陷；债务会累积“利息”，降低后续开发效率，需要及时重构偿还。

## 6.常见敏捷方法

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203153536140.png)
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203153548955.png)

1. **XP极限编程**：知名度最高；核心：沟通、简明、反馈、勇气；包含结对编程、重构、测试驱动开发、隐喻、现场客户等十多条实践。

   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203153108354.png)
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203153132377.png)
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203153155390.png)
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203153205596.png)
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203153216276.png)
   
2. Scrum：任务划分为待办项，以冲刺迭代，短会、增量演示交付。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203153245121.png)
3. FDD特征驱动开发：以客户价值的功能特征驱动开发。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203153438555.png)

4. ASD自适应开发、DSDM动态系统开发方法、Crystal水晶方法。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203153317208.png)
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203153414015.png)
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203153347089.png)

5. 敏捷建模：轻量级建模，拒绝过度文档。

## 7.敏捷常见误区

误区一：敏捷是”一个“过程 
误区二：敏捷仅是个软件过程 
误区三：敏捷是反文档的 
误区四：为了敏捷而敏捷 
误区五：重做就是重构
# 课后思考题

1. 通用框架活动有哪些？
2. 通用过程模型有哪些？
3. 瀑布模型的特点？
4. 螺旋模型的优缺点？
5. 敏捷宣言内容？什么是敏捷开发？敏捷有哪些过程模型？
