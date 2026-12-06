---
title: 第5章 设计概念
description: 本章介绍软件设计的定位、设计质量要求和设计原则，讲解抽象、模块化、信息隐藏、高内聚低耦合、重构等核心设计概念，区分概要 / 详细设计，介绍技术视角下四类软件设计。
pubDate: 2026-12-06
categories: [软件工程理论与实践]
tags: [软件工程, 设计概念]
draft: false
updatedDate: 2026-12-06
---

软件设计承接需求分析，把“做什么”的需求（SRS需求规格说明）转化为“怎么做”的设计模型与文档，作为软件编码的依据。Mitch Kapor的软件设计宣言提出良好软件设计三要素：**坚固、适用、愉悦**。分析模型经过转化生成设计模型。
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206145301783.png)
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206145313131.png)

# 一、设计与软件质量要求

1. 设计必须实现需求模型中的全部显式需求，同时满足利益相关者的隐含需求。
2. 设计文档要可读易懂，便于开发、测试、维护人员使用。
3. 完整描述软件的数据域、功能域、行为域。

# 二、软件设计原则

1. 避免井蛙之见；
2. 设计来源于分析模型；
3. 避免重复劳动；
4. 最小化软件与现实问题之间的知识距离；
5. 保持一致性与集成性；
6. 设计结构能够适应变化；
7. 异常条件下可以温和处理；
8. 区分设计与编码，二者不能等同；
9. 在创建设计的同时评估质量，不要等到完成后再评估；
10. 通过评审减少概念性语义错误。

# 三、软件设计基本概念

- **抽象**：分为数据抽象、过程抽象、控制抽象。
- **体系结构**：软件整体结构。
- **模式**：经过验证的成熟解决方案。
- **关注点分离**：将复杂问题拆分为多个子问题分别处理。
  ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206151722344.png)

- **模块化**：对数据和功能进行划分，便于管理程序。
  ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206151735008.png)

- **信息隐藏**：模块内部的算法、数据结构等细节对外隐藏，仅通过受控接口交互，减少局部改动带来的全局副作用，实现封装。
  ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206151744667.png)
  ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206151809533.png)

- **功能独立**：依靠**内聚性、耦合性**两个指标衡量。
  ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206151818301.png)

- **求精**：对抽象逐步补充实现细节。
- **方面**：理解全部需求对设计的影响。
- **重构**：不改变外部行为，优化内部结构。
- **面向对象设计概念**：设计类，实现分析类。

## 模块独立性：内聚与耦合

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206151835721.png)

1. **耦合**：衡量模块之间相互依赖程度。从差到好：内容耦合→公共耦合→外部耦合→控制耦合→标记耦合→非直接耦合，**希望耦合越低越好**。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206151855975.png)

2. **内聚**：衡量模块内部功能关联强度。从差到好：巧合内聚→逻辑内聚→时间内聚→过程内聚→通信内聚→信息内聚→功能内聚，**希望内聚越高越好**。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206151910854.png)


> 设计目标：**强内聚、弱耦合**。二者共同衡量模块独立性。

### 重构

不改变软件外部行为，改进内部结构；
针对冗余、无用元素、低效算法、不合理数据结构等设计缺陷做优化。

## OO面向对象设计概念

设计类分为实体类、边界类、控制类；包含继承、消息、多态特性。
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206152030189.png)


# 四、软件设计的阶段划分

1. **工程管理视角**
    - 概要设计：将需求转换为数据结构和软件系统架构。
    - 详细设计（构件级设计）：细化得到详细数据结构与算法。
2. **技术视角**：**数据设计、体系结构设计、接口设计、构件设计**。
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206152111773.png)
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206152118891.png)
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206152127771.png)

# 本章课后习题

1. 软件设计宣言是什么？ 
2. 从技术角度，软件设计有哪几种设计？

