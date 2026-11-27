<script setup lang='ts'>
import { computed } from 'vue'
import { currentUser } from '../auth/session'
import UserAvatar from '../components/UserAvatar.vue'

const roleLabel = computed(() => {
  if (currentUser.value?.role === 'super_admin') return '超级管理员'
  if (currentUser.value?.role === 'admin') return '管理员'
  return '运营人员'
})
</script>

<template>
  <section class='profile-panel' aria-label='个人详情'>
    <div class='profile-summary'>
      <UserAvatar :initials='currentUser?.username.slice(0, 2).toUpperCase() ?? "U"' />
      <div class='profile-summary-copy'>
        <strong>{{ currentUser?.username ?? '用户' }}</strong>
        <span>{{ roleLabel }}</span>
      </div>
    </div>

    <dl class='profile-fields'>
      <div class='profile-row'>
        <dt>用户名</dt>
        <dd>{{ currentUser?.username ?? '—' }}</dd>
      </div>
      <div class='profile-row'>
        <dt>账号 ID</dt>
        <dd>{{ currentUser?.id ?? '—' }}</dd>
      </div>
      <div class='profile-row'>
        <dt>账号角色</dt>
        <dd>{{ roleLabel }}</dd>
      </div>
      <div class='profile-row'><dt>姓名</dt><dd>{{ currentUser?.displayName || '—' }}</dd></div>
      <div class='profile-row'><dt>职位</dt><dd>{{ currentUser?.position || '—' }}</dd></div>
      <div class='profile-row'><dt>部门</dt><dd>{{ currentUser?.department || '—' }}</dd></div>
      <div class='profile-row'><dt>手机号</dt><dd>{{ currentUser?.phone || '—' }}</dd></div>
      <div class='profile-row'><dt>邮箱</dt><dd>{{ currentUser?.email || '—' }}</dd></div>
    </dl>
  </section>
</template>

<style scoped>
.profile-panel {
  width: 100%;
  overflow: hidden;
  background: var(--surface);
  border: 1px solid var(--divider);
  border-radius: 22px;
  box-shadow: 0 8px 24px rgb(20 21 25 / 4%);
}

.profile-summary {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 20px 24px;
  border-bottom: 1px solid var(--divider);
}

.profile-summary-copy {
  display: grid;
  gap: 4px;
}

.profile-summary-copy strong {
  font-size: 14px;
  font-weight: 600;
}

.profile-summary-copy span {
  color: var(--on-surface-muted);
  font-size: 12px;
}

.profile-fields {
  margin: 0;
  padding: 0 24px;
}

.profile-row {
  display: grid;
  min-height: 56px;
  grid-template-columns: 140px minmax(0, 1fr);
  align-items: center;
  border-bottom: 1px solid var(--divider-subtle);
}

.profile-row:last-child {
  border-bottom: 0;
}

.profile-row dt {
  color: var(--on-surface-muted);
  font-size: 12px;
}

.profile-row dd {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 13px;
}

@media (max-width: 560px) {
  .profile-summary {
    padding: 18px;
  }

  .profile-fields {
    padding: 0 18px;
  }

  .profile-row {
    grid-template-columns: 104px minmax(0, 1fr);
  }
}
</style>
