---
title: 第3章 理解需求
description: 本章区分功能与非功能需求，完整介绍需求工程全部活动，讲解需求分析模型四大组成元素，结合实例说明用例、类图、状态图在需求建模当中的使用。
pubDate: 2026-12-03
categories: [软件工程理论与实践]
tags: [软件工程, 理解需求]
draft: false
updatedDate: 2026-12-06
---

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203154240589.png)

# 一、需求的类型

1. **功能性需求**：描述系统应当完成什么功能、向用户或其他系统提供哪些服务。
2. **非功能性需求**：约束条件、质量属性、外部接口、遵循标准，限定解决方案选择范围（平台、编程语言、工具等）。
    - 分为三大类：**产品需求、机构需求、外部需求**
    - 包含：性能、可用性、空间、可移植性、互操作性、交付、实现、标准、隐私、安全、道德、立法需求等。
	![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203154318404.png)
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203154356666.png)

# 二、需求工程

需求工程分为两大阶段：需求获取阶段、需求规格说明与确认管理阶段。

## 需求工程‑I

1. **起始**：建立对问题的基本理解，明确干系人、预期解决方案，搭建开发方与客户初步协作关系。
2. **导出**：收集全部利益相关者的需求。
3. **精化**：构建分析模型，描述系统的数据、功能、行为需求。
4. **协商**：多方沟通，达成现实、一致、可实现的系统交付目标。

## 需求工程‑II

5. **规格说明**：表达需求，形式可以是：书面文档、分析模型、形式化数学模型、用例/场景、原型。
6. **确认**：审查校验需求，查找：解释错误、信息缺失、歧义、需求不一致、冲突、不可实现需求。
7. **需求管理**：全程维护、追踪需求。

# 三、构建需求模型（分析模型的4类元素）

1. **基于场景的元素**：功能描述、**用例**。从参与者视角描述人与系统交互场景。

> 用例需要明确：主/次要参与者、参与者目标、前置条件、主要交互功能、异常场景、交互变体、系统信息变更、外部环境通知、需要获取的信息。

2. **基于类的元素**：从场景中抽象出类、属性、方法，产出类图。
3. **行为元素**：描述系统状态变化，产出**状态图**。
4. **面向数据流元素**：描述数据流转，产出**数据流图**。

## SafeHome家庭安防系统示例

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203154654507.png)
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203154705185.png)
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203154716748.png)
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203154728140.png)

展示完整用例编写：参与者、目标、前提条件、触发器、优先级、使用频率、接口方式、次要参与者，同时识别尚未解决的遗留问题；配套用例图、类图、状态图。
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203154744493.png)
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203154755608.png)
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261203154803811.png)

# 课后思考题

1. 需求工程的任务有哪些？
2. 需求模型的元素有哪些？

