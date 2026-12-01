<script setup lang='ts'>
import { RouterLink } from 'vue-router'

const foundation = [
  {
    label: '前端',
    value: 'Vue 3 · Vite · TypeScript',
  },
  {
    label: '数据库',
    value: 'MySQL 8.4',
  },
  {
    label: '缓存',
    value: 'Redis 7.4',
  },
]

const nextSteps = [
  {
    title: '运营范围',
    detail: '首期模块、角色与流程',
  },
  {
    title: '后端方案',
    detail: '框架选型与 API 合约',
  },
  {
    title: '数据模型',
    detail: '业务表、指标口径与缓存边界',
  },
]

const operatingScenarios = [
  { label: '淘宝运营看板', path: '/taobao' },
  { label: '库存监控', path: '/inventory' },
  { label: '企业规划', path: '/enterprise-planning' },
]
</script>

<template>
  <nav class='overview-scenarios' aria-label='运营中心场景'>
    <span class='scenario-label'>运营中心场景</span>
    <div class='scenario-list' role='list'>
      <RouterLink
        v-for='scenario in operatingScenarios'
        :key='scenario.path'
        :to='scenario.path'
        class='scenario-chip'
      >{{ scenario.label }}</RouterLink>
    </div>
  </nav>

  <section class='section-block' aria-labelledby='foundation-title'>
    <div class='section-heading'>
      <h2 id='foundation-title'>技术栈</h2>
    </div>
    <div class='foundation-list'>
      <article v-for='item in foundation' :key='item.label' class='foundation-item'>
        <span class='foundation-label'>{{ item.label }}</span>
        <strong class='foundation-value'>{{ item.value }}</strong>
      </article>
    </div>
  </section>

  <section class='section-block' aria-labelledby='next-title'>
    <div class='section-heading'>
      <h2 id='next-title'>待确认</h2>
    </div>
    <div class='next-list' role='list'>
      <article v-for='item in nextSteps' :key='item.title' class='next-item' role='listitem'>
        <strong>{{ item.title }}</strong>
        <p>{{ item.detail }}</p>
      </article>
    </div>
  </section>
</template>

<style scoped>
.overview-scenarios {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: 2px 0 14px;
}

.scenario-label {
  color: var(--on-surface-muted);
  font-size: 12px;
  white-space: nowrap;
}

.scenario-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.scenario-chip {
  display: inline-flex;
  min-height: 28px;
  align-items: center;
  padding: 0 12px;
  color: var(--on-surface-muted);
  background: var(--surface);
  border: 1px solid var(--divider-subtle);
  border-radius: 999px;
  font-size: 12px;
  white-space: nowrap;
  transition: color 120ms ease-out, border-color 120ms ease-out;
}

.scenario-chip:hover {
  color: #076b64;
  border-color: #0f8e84;
}
</style>
