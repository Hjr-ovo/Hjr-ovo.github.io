---
title: 第6章 体系结构设计
description: 本章阐述软件体系结构的重要性，讲解体系结构五大组成要素、构件与对象的区别，介绍主流体系结构风格，说明体系结构设计步骤以及水平、垂直两种分割方式及其带来的优势。
pubDate: 2026-12-06
categories: [软件工程理论与实践]
tags: [软件工程, 体系结构设计]
draft: false
updatedDate: 2026-12-06
---

# 一、软件体系结构（SA）定义

软件体系结构是描述系统形式与结构的综合高层框架。

> **体系结构 = 构件 + 连接件 + 拓扑结构 + 约束 + 质量**

1. **构件（Component）**：具备功能的可复用软件单元，承担计算或数据存储；可以是模块、类、对象、数据库、文件。
    - 构件 vs 对象：构件属于设计概念，对象是实现技术；构件规模可大可小；构件严格封装内部数据，靠接口访问；对象复用依靠继承，构件依靠组装复用。
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206153003617.png)
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206153033171.png)

2. **连接（Connection）**：实现构件之间行为关联、信息传递。包含两部分：**连接机制（物质基础）、连接协议（交互规则）**。
![](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206153054878.png)
3. **拓扑结构**：构件与连接件的组织排布；
4. **约束**：设计与环境限制；
5. **质量**：系统需要满足的各类质量属性。

# 二、软件体系结构风格

每一类体系结构风格包含：一组构件、一组连接件、集成约束、语义模型。 主要体系结构风格：

1. **数据流风格**：管道‑过滤器、批处理序列；数据流经各个过滤器完成加工。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206153223590.png)

2. **以数据为中心（仓库）风格**：以中央数据仓库为核心，各构件围绕共享数据存储工作。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206153206690.png)

3. **调用‑返回风格（主程序‑子过程）**：层次化的程序调用结构，关注扇入、扇出、深度、宽度。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206153238612.png)

4. **面向对象风格**：构件为类与对象；数据和操作封装，依靠消息、函数调用完成对象间交互，内部信息封装隐藏。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206153249012.png)

5. **层次风格**：系统分层，上层调用下层服务。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206153312230.png)

6. **客户机‑服务器（C/S、B/S）**：客户端请求，服务器提供服务。
7. **MVC模型‑视图‑控制器**：分离数据、界面显示、业务控制。
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206153355262.png)
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206153408152.png)

# 三、体系结构设计流程

1. 收集场景；
2. 获取需求、约束、运行环境描述；
3. 选定适配的体系结构风格/模式，从模块视图、过程视图、数据流视图多角度描述；
4. 逐项评估系统质量属性；
5. 分析质量属性对体系结构要素的敏感性；
6. 根据敏感性分析筛选、确定候选体系结构方案。

# 四、体系结构分割：水平分块、垂直分块

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206153450282.png)

1. **垂直分块（功能分解）**：按业务功能划分独立模块分支，使用控制模块协调模块间通信。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206153503113.png)

2. **水平分块（服务分层）**：按职责分层，例如经典三层架构：**表示层、业务逻辑层、数据存储层**；决策者模块放在高层，工作执行模块放在下层。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206153519975.png)

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206153540875.png)


分割体系结构带来的好处：便于测试、便于维护、减少错误负作用传播、易于软件扩展。

# 本章课后习题

1. 软件体系结构风格有哪几种？ 
2. 体系结构设计的过程如何？

