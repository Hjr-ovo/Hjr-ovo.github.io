---
title: 第4章 需求建模：场景、信息与类分析总结
description: 本章讲解需求分析的定位与建模原则，介绍场景、类、行为、流四类需求模型，结合SafeHome案例讲解用例、活动图、泳道图，介绍数据建模、基于类建模、CRC模型以及实体/边界/控制三类分析类。
pubDate: 2026-12-06
categories: [软件工程理论与实践]
tags: [软件工程]
draft: false
updatedDate: 2026-12-06
---

需求分析的任务是明确软件特性、外部接口与约束，在前期需求基础上细化需求，构建分析模型，**分析模型充当系统描述与设计模型之间的桥梁**。

# 一、需求建模经验原则

1. 聚焦业务域需求，保持较高抽象层级；
2. 每个模型元素加深对需求、信息域、功能、系统行为的理解；
3. 基础设施、非功能相关内容推迟至设计阶段；
4. 降低系统内部关联；
5. 模型对所有利益相关者有价值；
6. 尽量保持模型简洁。

# 二、需求分析四大模型元素

1. **基于场景模型**：用例、用户故事；从参与者视角描述系统使用场景。
2. **类模型**：类图、协作图；描述系统类、对象以及协作关系。
3. **行为模型**：状态图、顺序图；刻画系统动态行为与状态变迁。
4. **流模型**：数据流图、数据模型；表达系统的数据流转。
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206141521964.png)

# 三、基于场景建模（用例）

引用Ivar Jacobson观点：用例定义系统外部参与者以及系统要完成的工作。编写用例需要思考4个问题：写什么、写多少、详细程度、如何组织。

1. **写什么**：通过需求会议、QFD等，识别干系人、问题范围、目标、优先级、功能与信息对象，梳理参与者执行的功能。以SafeHome安防系统的摄像头监视功能作为实例。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206143315022.png)

2. **写多少**：可以非正式文本叙述，复杂场景采用结构化正式用例。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206143349215.png)
   ![](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206143537929.png)

3. **用例组成要素**：参与者、场景步骤、优先级、增量版本、使用频率、使用方式、次要参与者；同时写明**前置条件、触发条件、异常分支、未解决问题**。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206143643610.png)
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206143701864.png)
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206143722973.png)
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206143758221.png)
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206143816279.png)
4. **用例图**：可视化表达参与者与各个用例之间的关系。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206143939714.png)

5. **活动图**：描述活动控制流，包含跃迁、分叉（并发）、联结（同步）；只描述做什么，不描述由谁完成。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206143959867.png)
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206144044505.png)

6. **泳道图**：扩展活动图，划分泳道，标明每个活动对应的参与者或者分析类，明确责任归属。
   ![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206144056670.png)


# 四、数据建模

把关注点放在数据域，处理数据对象，建立客户抽象模型，描述各个数据对象之间的关联关系。

# 五、基于类的建模

用来描述系统对象、对象操作（方法）、对象层级关系、对象之间协作。

- 模型组成：类与对象、属性、操作、CRC模型、协作图、包。

## System类的类图
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206144257109.png)

## CRC模型（类‑职责‑协作者）

采用索引卡片形式识别系统类；卡片顶部写类名，左侧写该类的职责，右侧写与之协作的其他类。
![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206144318641.png)

![image.png](https://raw.githubusercontent.com/Hjr-ovo/Picture-host/main/picture/20261206144217890.png)


## 三类分析类

1. **实体类（业务类）**：从业务需求中直接提取，代表业务实体，如平面图、传感器。
2. **边界类**：实现用户交互接口，如界面、报表。
3. **控制类**：管理业务工作单元，负责实体对象增改、边界类实例化、对象间复杂通信、数据交互确认。

# 课后思考题

1. 需求分析的元素有哪些？
2. 基于类的模型的元素包括哪些？
3. 什么是CRC？
