# 开发流程

## 开始前

运行 `dsh-plugin-tools --version`。缺少工具时，先询问用户是否允许全局安装。获准后由助手按[安装说明](https://github.com/over04/dsh-plugin-tools#安装)安装，再开始开发；未获准则暂停开发。

按任务查阅[公共开发规范](https://github.com/over04/dsh-plugin-tools/blob/main/docs/plugin-development.md)和[插件开发笔记](development.md)。

## 提交和推送前

执行 `git commit` 或 `git push` 前，先构建插件，再测试最低和最高 DSH 版本。推送时测试以待推送提交的内容为准。

```sh
npm run build
dsh-plugin-tools compat run
```

测试通过再提交或推送。同一份内容已通过就不重跑；内容有改动就重新测试。
