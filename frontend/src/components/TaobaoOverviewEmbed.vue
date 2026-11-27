<script setup lang='ts'>
const taobaoOverviewUrl = import.meta.env.VITE_TAOBAO_SYCM_URL
</script>

<template>
  <section class='section-block' aria-labelledby='taobao-overview-title'>
    <div class='section-heading'>
      <div>
        <p class='eyebrow'>TAOBAO / SYCM</p>
        <h2 id='taobao-overview-title'>淘宝经营概览</h2>
      </div>
      <a
        class='quiet-link'
        :href='taobaoOverviewUrl'
        target='_blank'
        rel='noopener noreferrer'
      >
        在新窗口打开
      </a>
    </div>
    <div class='taobao-frame' @wheel.prevent>
      <iframe
        :src='taobaoOverviewUrl'
        title='淘宝生意参谋经营概览'
        referrerpolicy='strict-origin-when-cross-origin'
        scrolling='no'
      ></iframe>
    </div>
    <p class='taobao-fallback-note'>嵌入区域已禁用滚轮滚动，页面内点击仍可操作；需要完整视图时请在新窗口打开。</p>
  </section>
</template>

<style scoped>
.taobao-frame {
  position: relative;
  overflow: hidden;
  height: 385px;
  background: var(--surface);
  border: 1px solid var(--divider);
  border-radius: 18px;
}

.taobao-frame iframe {
  position: absolute;
  top: -127px;
  left: 0;
  display: block;
  width: 100%;
  height: 1000px;
  border: 0;
  background: var(--surface);
}

.taobao-fallback-note {
  margin: 8px 0 0;
  color: var(--on-surface-muted);
  font-size: 11px;
  line-height: 1.6;
}
</style>
