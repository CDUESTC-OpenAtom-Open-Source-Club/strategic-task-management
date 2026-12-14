<script setup lang="ts">
import {
  Download,
  Warning,
  Aim,
  Refresh,
  QuestionFilled,
  Top,
  Close
} from '@element-plus/icons-vue'
import { useApprovalCenter } from '@/features/approval/lib/useApprovalCenter'
import BreadcrumbNav from '@/shared/ui/layout/BreadcrumbNav.vue'
import AlertDistributionChart from '@/shared/ui/charts/AlertDistributionChart.vue'
import TaskSankeyChart from '@/shared/ui/charts/TaskSankeyChart.vue'
import SourcePieChart from '@/shared/ui/charts/SourcePieChart.vue'
import {
  useDashboardView,
  type DashboardViewProps
} from '@/features/dashboard/model/useDashboardView'

const props = defineProps<DashboardViewProps>()

const {
  _benchmarkChartHeight,
  _benchmarkViewMode,
  _departmentOptions,
  _getBenchmarkTitle,
  _getDepartmentCardTitle,
  _getDeptStats,
  _handleBenchmarkClick,
  _handleFilterApply,
  _hasActiveFilters,
  _kpiCards,
  _radarStats,
  _resetFilters,
  _showFilterFeature,
  applyFilters,
  authStore,
  benchmarkChartRef,
  benchmarkSectionRef,
  benchmarkData,
  benchmarkChartHasData,
  benchmarkChartEmptyText,
  briefMonthApproved,
  canViewAllDepartments,
  collegeBarData,
  collegeChartHasData,
  collegeChartEmptyText,
  collegeChartRef,
  collegeIndicatorSummary,
  collegeLevelsLoading,
  collegeSupervision,
  collegeTrendLoading,
  collegeMonthIndicatorStats,
  collegeMonthIndicators,
  collegeMonthlyStackedData,
  collegeRankingChartRef,
  collegeRankingHasData,
  collegeRankingMonth,
  collegeSelectedMonth,
  createChartInstance,
  currentDepartment,
  currentRole,
  dashboardData,
  dashboardStore,
  delayedTasks,
  delayedTasksLoading,
  drilledCollege,
  drilledDept,
  filterForm,
  filteredCollegeMonthIndicators,
  filteredDeptIndicators,
  filteredMonthIndicators,
  getCollegeRankingData,
  getIndicatorStatus,
  getStatusClass,
  getStatusText,
  ratingLevelText,
  handleSummaryDrillClick,
  handleBackToColleges,
  handleBackToDepts,
  handleBreadcrumbNavigate,
  handleCloseCollegeMonthIndicatorCard,
  handleCloseIndicatorCard,
  handleCloseMonthIndicatorCard,
  handleCollegeMonthChange,
  handleCollegeRankingMonthChange,
  handleExport,
  exportComprehensiveReport,
  exporting,
  handleMonthChange,
  handleResize,
  handleSankeyLinkClick,
  handleSankeyNodeClick,
  handleIndicatorRowClick,
  handleCloseIndicatorDetail,
  selectedIndicatorDetail,
  handleSourceClick,
  handleStatusFilterClick,
  handleUrge,
  handleUrgeAll,
  urgeAllLoading,
  urgeAllProgress,
  superadminReadOnly,
  helpTexts,
  initBenchmarkChart,
  initCollegeChart,
  initCollegeRankingChart,
  initRadarChart,
  isChartContainerReady,
  isCollegeDrillDown,
  isDataEmpty,
  isDataLoading,
  isDrillDown,
  isFallbackMode,
  loadEcharts,
  loadReminderStatuses,
  messageStore,
  monthIndicatorStats,
  monthIndicators,
  monthlyStackedData,
  // 2026-11-27：指标异动汇总的数据源此前没有接进模板（模板取不到该绑定，卡片恒为空态）
  mutationSummary,
  orgStore,
  radarChartRef,
  radarData,
  reloadData,
  reminderStatuses,
  remindingMap,
  selectedBenchmarkDept,
  selectedDeptIndicators,
  selectedDeptStats,
  selectedMonth,
  selectedMonthInCollegeDrillDown,
  selectedMonthInDrillDown,
  selectedStatusFilter,
  collegeDrillStatusFilter,
  handleCollegeStatusFilterClick,
  pageHasError,
  showSkeleton,
  showCollegeMonthIndicatorCard,
  showFilterPanel,
  showIndicatorCard,
  showMonthIndicatorCard,
  stackedBarData,
  statusColors,
  strategicStore,
  timeContext
} = useDashboardView(props)

// P7 待办/已办入口：首页直接展示待办并直达审批中心
const approvalCenterCard = useApprovalCenter()
function openApprovalCenterFromDashboard() {
  approvalCenterCard.openApprovalCenter(null)
}
</script>

<template>
  <div class="dashboard-view">
    <!-- 顶部工具栏 -->
    <div class="dashboard-toolbar">
      <div class="toolbar-right">
        <!-- 2026-10-29 用户定案：导出报表改为综合报表（总览/部门/学院/滞后/附件 五页签单文件） -->
        <el-button
          type="primary"
          :icon="Download"
          :loading="exporting"
          @click="exportComprehensiveReport"
        >
          导出综合报表
        </el-button>
      </div>
    </div>

    <!-- P7 待办/已办入口卡：待办直达审批中心 -->
    <el-alert
      v-if="(messageStore?.todoCount || 0) > 0"
      type="warning"
      :closable="false"
      class="dashboard-todo-card"
      @click="openApprovalCenterFromDashboard"
    >
      <template #title>
        <span class="dashboard-todo-card__text">
          您有 <strong>{{ messageStore?.todoCount || 0 }}</strong> 条待办尚未处理，点击进入审批中心
        </span>
      </template>
    </el-alert>

    <!-- 降级模式提示 - Requirements 1.4, 10.5 -->
    <el-alert
      v-if="isFallbackMode"
      title="降级模式"
      type="warning"
      show-icon
      :closable="false"
      class="fallback-mode-alert"
    >
      <template #default>
        <span class="fallback-alert-content">
          当前使用离线数据，部分功能可能受限。
          <el-button link type="primary" size="small" @click="reloadData()">
            <el-icon><Refresh /></el-icon>
            重新连接
          </el-button>
        </span>
      </template>
    </el-alert>

    <!-- 加载状态骨架屏 - Requirement 1.5 -->
    <template v-if="isDataLoading || showSkeleton">
      <!-- AI 摘要骨架屏 -->
      <section class="ai-summary-card skeleton-card">
        <div class="summary-icon">
          <el-skeleton-item variant="circle" style="width: 48px; height: 48px" />
        </div>
        <div class="summary-content" style="flex: 1">
          <el-skeleton :rows="2" animated />
        </div>
        <div class="summary-stats">
          <el-skeleton-item variant="rect" style="width: 80px; height: 40px" />
        </div>
      </section>

      <!-- 图表区域骨架屏 -->
      <el-row :gutter="16" class="chart-section">
        <el-col v-for="i in 3" :key="i" :xs="24" :md="8">
          <el-card shadow="hover" class="chart-card">
            <template #header>
              <el-skeleton-item variant="text" style="width: 120px" />
            </template>
            <el-skeleton :rows="6" animated />
          </el-card>
        </el-col>
      </el-row>

      <!-- 部门排名骨架屏 -->
      <div class="chart-section deep-charts benchmark-section">
        <div class="benchmark-col">
          <el-card shadow="hover" class="chart-card glass-card">
            <template #header>
              <el-skeleton-item variant="text" style="width: 200px" />
            </template>
            <el-skeleton :rows="8" animated />
          </el-card>
        </div>
      </div>
    </template>

    <!-- 数据为空状态 - Requirement 1.6 -->
    <template v-else-if="isDataEmpty">
      <section class="empty-state-container">
        <el-empty description="暂无数据" :image-size="200">
          <template #description>
            <div class="empty-description">
              <p>当前还没有下发到本单位的指标任务</p>
              <p class="empty-hint">上级下发任务后，这里会自动显示对应数据</p>
            </div>
          </template>
          <el-button type="primary" @click="reloadData()">
            <el-icon><Refresh /></el-icon>
            重新加载
          </el-button>
        </el-empty>
      </section>
    </template>

    <!-- 错误状态提示 -->
    <template v-else-if="pageHasError">
      <section class="error-state-container">
        <el-alert
          :title="pageErrorMessage || '数据加载失败'"
          type="error"
          show-icon
          :closable="false"
        >
          <template #default>
            <div class="error-actions">
              <el-button type="primary" size="small" @click="reloadData()">
                <el-icon><Refresh /></el-icon>
                重试
              </el-button>
            </div>
          </template>
        </el-alert>
      </section>
    </template>

    <!-- 正常数据展示 -->
    <template v-else>
      <!-- AI 智能摘要卡片 -->
      <section class="ai-summary-card">
        <div class="summary-icon">
          <el-icon :size="28"><Aim /></el-icon>
        </div>
        <div class="summary-content">
          <div class="summary-header">
            <span class="summary-tag">任务完成简报</span>
            <span class="summary-time"
              >| {{ timeContext.currentYear }} 年度 · 更新于
              {{ new Date().toLocaleDateString() }}</span
            >
          </div>
          <p class="summary-text">
            {{ timeContext.currentYear }} 年度当前已下发
            <span class="highlight-primary">{{ collegeSupervision.dispatchedTotal }}</span>
            项指标。
            <!-- 2026-11-18 折中方案（PR #131 采纳内核）：非审定月简报正文替换为空态文案，
                 只保留「已下发 n」（永远真实）与未填报督办提示；审定月照常显示完整简报 -->
            <template v-if="briefMonthApproved">
              超前完成
              <span class="highlight-primary">{{ collegeSupervision.ahead }}</span>
              项、正常推进 {{ collegeSupervision.normal }} 项、滞后
              {{ collegeSupervision.delayed }} 项。
              <!-- H3（2026-09-19 定案）：滞后口径统一为人工鉴定三档（levelDistribution），与圆环图同源；
                   2026-11-17 起数据来自月报鉴定（appraisal 优先 self），审核完成后随看板同步刷新 -->
              <template v-if="(collegeSupervision.delayed ?? 0) > 0">
                其中
                <span class="highlight-danger">{{ collegeSupervision.delayed }} 项</span>
                已鉴定为滞后。
              </template>
              <template v-else> 暂无滞后鉴定。 </template>
              总体完成率
              <span class="highlight-success">{{ collegeSupervision.completionRate }}%</span>。
            </template>
            <!-- 2026-11-18 措辞微调：原「本月尚未审定…」与紧随的「本月 N 个学院未填报…」
                 督办句连排时两个「本月」开头重复；改「当月简报」起句避免重复，
                 语义不变（选中月无 APPROVED 鉴定内容时简报不展开，审定后自动更新） -->
            <template v-else> 当月简报尚未审定，完成后自动更新。 </template>
            <!-- 2026-11-17 新口径：未填报学院灰柱督办（可见谁没报，审核/上报后自动消除） -->
            <template v-if="(collegeSupervision.unreportedColleges ?? 0) > 0">
              本月
              <span class="highlight-danger"
                >{{ collegeSupervision.unreportedColleges }} 个学院</span
              >
              未填报（{{ collegeSupervision.unreportedNames.join('、') }}），已灰柱督办。
            </template>
            <button type="button" class="drill-btn" @click.prevent="handleSummaryDrillClick">
              查看分布明细 →
            </button>
          </p>
        </div>
      </section>
      <!-- 面包屑导航 -->
      <BreadcrumbNav
        v-if="dashboardStore.breadcrumbs.length > 1"
        :items="dashboardStore.breadcrumbs"
        @navigate="handleBreadcrumbNavigate"
      />

      <!-- KPI 核心矩阵（升级版）- 暂时隐藏 -->
      <!--
    <el-row :gutter="16" class="stat-cards">
      <el-col v-for="(kpi, idx) in kpiCards" :key="idx" :xs="24" :sm="12" :md="6">
        <div class="kpi-card" :class="'kpi-' + kpi.gradient">
          <div class="kpi-header">
            <div class="header-left" style="display: flex; align-items: center; gap: 4px;">
              <span class="kpi-label">{{ kpi.label }}</span>
              <el-tooltip :content="kpi.helpText" placement="top" effect="light">
                <el-icon class="help-icon"><QuestionFilled /></el-icon>
              </el-tooltip>
            </div>
            <div class="kpi-trend" :class="kpi.isUp ? 'up' : 'down'">
              <el-icon v-if="kpi.isUp"><Top /></el-icon>
              <el-icon v-else><Bottom /></el-icon>
              {{ kpi.trend }}%
            </div>
          </div>
          <div class="kpi-body">
            <span class="kpi-value">{{ kpi.value }}</span>
            <span class="kpi-unit">{{ kpi.unit }}</span>
          </div>
          <div class="kpi-footer">
            <span class="kpi-predict">预测: {{ kpi.predict }}{{ kpi.unit }}</span>
            <span class="kpi-desc">{{ kpi.desc }}</span>
          </div>
          <div class="kpi-progress">
            <div class="kpi-progress-bar" :style="{ width: kpi.percent + '%' }"></div>
          </div>
        </div>
      </el-col>
    </el-row>
    -->

      <!-- 中间深度图表层 -->
      <div
        ref="benchmarkSectionRef"
        class="chart-section deep-charts benchmark-section"
        :class="{ 'has-detail': showIndicatorCard || showMonthIndicatorCard }"
      >
        <!-- 部门排名对标（仅战略发展部显示） -->
        <div v-if="currentRole === 'strategic_dept'" class="benchmark-col">
          <el-card shadow="hover" class="chart-card glass-card benchmark-card">
            <template #header>
              <div class="card-header benchmark-header">
                <div class="header-left">
                  <div style="display: flex; align-items: center; gap: 4px">
                    <span class="card-title benchmark-title">
                      {{ isDrillDown ? `${drilledDept} - 月度趋势` : '部门指标完成情况' }}
                      <span class="title-tag-italic">{{
                        isDrillDown ? 'TREND' : 'DISTRIBUTION'
                      }}</span>
                    </span>
                    <el-tooltip
                      :content="
                        isDrillDown
                          ? '显示该部门每月的指标完成情况'
                          : '显示各职能部门各自上报的指标完成情况，不含下发给学院的指标'
                      "
                      placement="top"
                      effect="light"
                    >
                      <el-icon class="help-icon"><QuestionFilled /></el-icon>
                    </el-tooltip>
                  </div>
                  <span v-if="!isDrillDown" class="card-subtitle">
                    {{ `${selectedMonth}月 · 职能部门指标 · 点击柱形查看趋势` }}
                  </span>
                </div>
                <div class="header-right">
                  <!-- 下钻状态显示返回按钮 -->
                  <el-button
                    v-if="isDrillDown"
                    type="primary"
                    size="small"
                    class="back-btn"
                    @click="handleBackToDepts"
                  >
                    <el-icon><Top /></el-icon>
                    返回部门视图
                  </el-button>
                  <!-- 月份筛选器 -->
                  <div v-else class="month-filter">
                    <span class="filter-label">月份:</span>
                    <el-select
                      v-model="selectedMonth"
                      size="small"
                      class="month-select"
                      @change="handleMonthChange"
                    >
                      <el-option v-for="m in 12" :key="m" :label="`${m}月`" :value="m" />
                    </el-select>
                  </div>
                </div>
              </div>
            </template>
            <!-- 2026-11-18（PR #127 评审意见 A）：鉴定汇总接口失败/无数据时展示空态占位，
                 不再画与鉴定无关的启发式柱（配合 loadAppraisalSummary 的错误提示） -->
            <div
              v-show="benchmarkChartHasData"
              ref="benchmarkChartRef"
              class="benchmark-chart"
            ></div>
            <el-empty
              v-if="!benchmarkChartHasData"
              :description="benchmarkChartEmptyText"
              :image-size="80"
            />
          </el-card>
        </div>

        <!-- 指标完成情况卡片（选中部门后显示，下钻时隐藏）
             2026-11-27：未选部门时整卡不渲染。原先是 v-show（只是 display:none），
             「· 0 项指标」「该部门暂无接收的指标」仍留在 DOM 里，按页面文字抓取会被当成缺陷。
             展开 / 收起动画由外层 .indicator-col 与 .indicator-card-wrapper 的过渡负责，不受影响：
             关闭时先播 400ms 退出动画，之后 selectedBenchmarkDept 置空、卡片才移出 DOM -->
        <div
          v-if="currentRole !== 'secondary_college' && !isDrillDown"
          class="indicator-col"
          :class="{ visible: showIndicatorCard }"
        >
          <div class="indicator-card-wrapper">
            <el-card
              v-if="selectedBenchmarkDept"
              shadow="hover"
              class="chart-card glass-card indicator-status-card"
            >
              <template #header>
                <div class="card-header benchmark-header">
                  <div class="header-left">
                    <div style="display: flex; align-items: center; gap: 4px">
                      <span class="card-title benchmark-title"
                        >指标完成情况 <span class="title-tag-italic">STATUS</span></span
                      >
                      <el-tooltip
                        content="展示选中部门接收的各项指标及其完成状态"
                        placement="top"
                        effect="light"
                      >
                        <el-icon class="help-icon"><QuestionFilled /></el-icon>
                      </el-tooltip>
                    </div>
                    <span class="card-subtitle"
                      >{{ selectedBenchmarkDept }} ·
                      {{ selectedDeptIndicators.length }} 项指标</span
                    >
                  </div>
                  <div class="header-right">
                    <el-button link type="primary" size="small" @click="handleCloseIndicatorCard">
                      <el-icon><Close /></el-icon>
                      关闭
                    </el-button>
                  </div>
                </div>
              </template>
              <div class="indicator-status-list">
                <!-- 状态统计摘要 -->
                <div v-if="selectedDeptIndicators.length > 0" class="status-summary">
                  <span
                    class="status-summary-item ahead"
                    :class="{ active: selectedStatusFilter === 'ahead' }"
                    @click="handleStatusFilterClick('ahead')"
                  >
                    <span class="status-dot"></span>超前 {{ selectedDeptStats.ahead }}
                  </span>
                  <span
                    class="status-summary-item normal"
                    :class="{ active: selectedStatusFilter === 'normal' }"
                    @click="handleStatusFilterClick('normal')"
                  >
                    <span class="status-dot"></span>正常 {{ selectedDeptStats.normal }}
                  </span>
                  <span
                    class="status-summary-item delayed"
                    :class="{ active: selectedStatusFilter === 'delayed' }"
                    @click="handleStatusFilterClick('delayed')"
                  >
                    <span class="status-dot"></span>滞后
                    {{ selectedDeptStats.warning + selectedDeptStats.delayed }}
                  </span>
                </div>
                <div v-if="selectedDeptIndicators.length === 0" class="empty-indicator-list">
                  <el-empty description="该部门暂无接收的指标" :image-size="80" />
                </div>
                <div v-else-if="filteredDeptIndicators.length === 0" class="empty-indicator-list">
                  <el-empty description="没有符合筛选条件的指标" :image-size="80" />
                </div>
                <div v-else class="indicator-scroll-container">
                  <el-popover
                    v-for="indicator in filteredDeptIndicators"
                    :key="indicator.id"
                    placement="left"
                    :width="320"
                    trigger="hover"
                    popper-class="indicator-detail-popover"
                  >
                    <template #reference>
                      <div
                        class="indicator-status-item indicator-status-item--clickable"
                        :class="getStatusClass(indicator.status)"
                        role="button"
                        tabindex="0"
                        @click="handleIndicatorRowClick(indicator)"
                        @keydown.enter="handleIndicatorRowClick(indicator)"
                      >
                        <div class="indicator-info">
                          <div class="indicator-name" :title="indicator.name">
                            {{ indicator.name }}
                          </div>
                          <div class="indicator-meta">
                            <span
                              class="indicator-type-tag"
                              :class="
                                indicator.type1 === '定性'
                                  ? 'type-qualitative'
                                  : 'type-quantitative'
                              "
                              >{{ indicator.type1 }}</span
                            >
                          </div>
                        </div>
                        <div
                          class="indicator-status-badge"
                          :class="getStatusClass(indicator.status)"
                        >
                          {{ getStatusText(indicator.status) }}
                        </div>
                      </div>
                    </template>
                    <div class="indicator-detail-content">
                      <h4 class="detail-title">{{ indicator.name }}</h4>
                      <div class="detail-row">
                        <span class="detail-label">指标类型</span>
                        <span class="detail-value">{{ indicator.type1 }}</span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">权重</span>
                        <span class="detail-value">{{ indicator.weight }}</span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">所属战略任务</span>
                        <span class="detail-value task-content">{{
                          indicator.taskContent || '未关联'
                        }}</span>
                      </div>
                      <!-- 2026-12-08 需求2：行级填报内容与自评/鉴定等级（来自 indicator-levels） -->
                      <div class="detail-row">
                        <span class="detail-label">进度填报内容</span>
                        <span class="detail-value report-description">{{
                          indicator.description || '未填报'
                        }}</span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">填报附件</span>
                        <span class="detail-value report-attachments">
                          <template v-if="indicator.attachments?.length">
                            <a
                              v-for="file in indicator.attachments"
                              :key="file.url"
                              :href="file.url"
                              target="_blank"
                              rel="noopener"
                              >{{ file.name }}</a
                            >
                          </template>
                          <span v-else class="detail-placeholder">未上传</span>
                        </span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">自评等级</span>
                        <span class="detail-value">{{
                          ratingLevelText(indicator.selfRating)
                        }}</span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">鉴定等级</span>
                        <span class="detail-value">{{
                          ratingLevelText(indicator.appraisalLevel)
                        }}</span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">完成状态</span>
                        <span class="detail-value">
                          <span class="status-tag" :class="getStatusClass(indicator.status)">
                            {{ getStatusText(indicator.status) }}
                          </span>
                        </span>
                      </div>
                    </div>
                  </el-popover>
                </div>
              </div>
            </el-card>
          </div>
        </div>

        <!-- 下钻后月份指标卡片（点击月份柱子后显示）
             2026-11-27：同「指标完成情况」卡，未选月份时整卡不渲染（原 v-show 会把
             「该月份暂无指标数据」留在 DOM 里），展开 / 收起动画同样由外层过渡负责 -->
        <div
          v-if="currentRole === 'strategic_dept' && isDrillDown"
          class="indicator-col"
          :class="{ visible: showMonthIndicatorCard }"
        >
          <div class="indicator-card-wrapper">
            <el-card
              v-if="selectedMonthInDrillDown !== null"
              shadow="hover"
              class="chart-card glass-card indicator-status-card"
            >
              <template #header>
                <div class="card-header benchmark-header">
                  <div class="header-left">
                    <div style="display: flex; align-items: center; gap: 4px">
                      <span class="card-title benchmark-title">
                        {{ drilledDept }} - {{ selectedMonthInDrillDown }}月指标
                        <span class="title-tag-italic">DETAIL</span>
                      </span>
                      <el-tooltip
                        content="展示选中部门在该月份的各项指标及其完成状态"
                        placement="top"
                        effect="light"
                      >
                        <el-icon class="help-icon"><QuestionFilled /></el-icon>
                      </el-tooltip>
                    </div>
                  </div>
                  <div class="header-right">
                    <el-button
                      link
                      type="primary"
                      size="small"
                      @click="handleCloseMonthIndicatorCard"
                    >
                      <el-icon><Close /></el-icon>
                      关闭
                    </el-button>
                  </div>
                </div>
              </template>
              <div class="indicator-status-list">
                <!-- 状态统计摘要 -->
                <div v-if="monthIndicators.length > 0" class="status-summary">
                  <span
                    class="status-summary-item ahead"
                    :class="{ active: selectedStatusFilter === 'ahead' }"
                    @click="handleStatusFilterClick('ahead')"
                  >
                    <span class="status-dot"></span>超前 {{ monthIndicatorStats.ahead }}
                  </span>
                  <span
                    class="status-summary-item normal"
                    :class="{ active: selectedStatusFilter === 'normal' }"
                    @click="handleStatusFilterClick('normal')"
                  >
                    <span class="status-dot"></span>正常 {{ monthIndicatorStats.normal }}
                  </span>
                  <span
                    class="status-summary-item delayed"
                    :class="{ active: selectedStatusFilter === 'delayed' }"
                    @click="handleStatusFilterClick('delayed')"
                  >
                    <span class="status-dot"></span>滞后
                    {{ monthIndicatorStats.warning + monthIndicatorStats.delayed }}
                  </span>
                </div>
                <div v-if="monthIndicators.length === 0" class="empty-indicator-list">
                  <el-empty description="该月份暂无指标数据" :image-size="80" />
                </div>
                <div v-else-if="filteredMonthIndicators.length === 0" class="empty-indicator-list">
                  <el-empty description="没有符合筛选条件的指标" :image-size="80" />
                </div>
                <div v-else class="indicator-scroll-container">
                  <el-popover
                    v-for="indicator in filteredMonthIndicators"
                    :key="indicator.id"
                    placement="left"
                    :width="320"
                    trigger="hover"
                    popper-class="indicator-detail-popover"
                  >
                    <template #reference>
                      <div
                        class="indicator-status-item indicator-status-item--clickable"
                        :class="getStatusClass(indicator.status)"
                        role="button"
                        tabindex="0"
                        @click="handleIndicatorRowClick(indicator)"
                        @keydown.enter="handleIndicatorRowClick(indicator)"
                      >
                        <div class="indicator-info">
                          <div class="indicator-name" :title="indicator.name">
                            {{ indicator.name }}
                          </div>
                          <div class="indicator-meta">
                            <span
                              class="indicator-type-tag"
                              :class="
                                indicator.type1 === '定性'
                                  ? 'type-qualitative'
                                  : 'type-quantitative'
                              "
                              >{{ indicator.type1 }}</span
                            >
                          </div>
                        </div>
                        <div
                          class="indicator-status-badge"
                          :class="getStatusClass(indicator.status)"
                        >
                          {{ getStatusText(indicator.status) }}
                          <!-- 2026-11-27 鉴定口径落地：预警快照降级为辅助小标（不改变行状态） -->
                          <span
                            v-if="indicator.alertHint"
                            class="alert-hint-tag"
                            title="该指标仍有未关闭的数据库预警"
                            >预警</span
                          >
                        </div>
                      </div>
                    </template>
                    <div class="indicator-detail-content">
                      <h4 class="detail-title">{{ indicator.name }}</h4>
                      <div class="detail-row">
                        <span class="detail-label">指标类型</span>
                        <span class="detail-value">{{ indicator.type1 }}</span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">权重</span>
                        <span class="detail-value">{{ indicator.weight }}</span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">所属战略任务</span>
                        <span class="detail-value task-content">{{
                          indicator.taskContent || '未关联'
                        }}</span>
                      </div>
                      <!-- 2026-12-08 需求2：行级填报内容与自评/鉴定等级（来自 indicator-levels） -->
                      <div class="detail-row">
                        <span class="detail-label">进度填报内容</span>
                        <span class="detail-value report-description">{{
                          indicator.description || '未填报'
                        }}</span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">填报附件</span>
                        <span class="detail-value report-attachments">
                          <template v-if="indicator.attachments?.length">
                            <a
                              v-for="file in indicator.attachments"
                              :key="file.url"
                              :href="file.url"
                              target="_blank"
                              rel="noopener"
                              >{{ file.name }}</a
                            >
                          </template>
                          <span v-else class="detail-placeholder">未上传</span>
                        </span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">自评等级</span>
                        <span class="detail-value">{{
                          ratingLevelText(indicator.selfRating)
                        }}</span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">鉴定等级</span>
                        <span class="detail-value">{{
                          ratingLevelText(indicator.appraisalLevel)
                        }}</span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">完成状态</span>
                        <span class="detail-value">
                          <span class="status-tag" :class="getStatusClass(indicator.status)">
                            {{ getStatusText(indicator.status) }}
                          </span>
                        </span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">统计月份</span>
                        <span class="detail-value">{{ selectedMonthInDrillDown }}月</span>
                      </div>
                    </div>
                  </el-popover>
                </div>
              </div>
            </el-card>
          </div>
        </div>
      </div>

      <!-- 学院看板（职能部门 + 战略发展部视角） -->
      <div
        v-if="currentRole === 'functional_dept' || currentRole === 'strategic_dept'"
        class="chart-section deep-charts college-section"
        :class="{ 'has-detail': showCollegeMonthIndicatorCard }"
      >
        <div class="college-col">
          <el-card shadow="hover" class="chart-card glass-card college-card">
            <template #header>
              <div class="card-header college-header">
                <div class="header-left">
                  <div style="display: flex; align-items: center; gap: 4px">
                    <span class="card-title college-title">
                      {{ isCollegeDrillDown ? `${drilledCollege} - 月度趋势` : '学院指标完成情况' }}
                      <span class="title-tag-italic">{{
                        isCollegeDrillDown ? 'TREND' : 'COLLEGE'
                      }}</span>
                    </span>
                    <el-tooltip
                      :content="
                        isCollegeDrillDown
                          ? '显示该学院每月的指标完成情况'
                          : '显示各学院的指标完成情况分布'
                      "
                      placement="top"
                      effect="light"
                    >
                      <el-icon class="help-icon"><QuestionFilled /></el-icon>
                    </el-tooltip>
                  </div>
                  <span v-if="!isCollegeDrillDown" class="card-subtitle">
                    {{ `${collegeSelectedMonth}月 · 按状态统计 · 点击柱形查看趋势` }}
                  </span>
                </div>
                <div class="header-right">
                  <!-- 下钻状态显示返回按钮 -->
                  <el-button
                    v-if="isCollegeDrillDown"
                    type="primary"
                    size="small"
                    class="back-btn"
                    @click="handleBackToColleges"
                  >
                    <el-icon><Top /></el-icon>
                    返回学院视图
                  </el-button>
                  <!-- 月份筛选器 -->
                  <div v-else class="month-filter">
                    <span class="filter-label">月份:</span>
                    <el-select
                      v-model="collegeSelectedMonth"
                      size="small"
                      class="month-select"
                      @change="handleCollegeMonthChange"
                    >
                      <el-option v-for="m in 12" :key="m" :label="`${m}月`" :value="m" />
                    </el-select>
                  </div>
                </div>
              </div>
            </template>
            <div v-loading="collegeLevelsLoading || collegeTrendLoading" class="college-chart-body">
              <div v-show="collegeChartHasData" ref="collegeChartRef" class="college-chart"></div>
              <el-empty
                v-if="!collegeChartHasData"
                :description="collegeChartEmptyText"
                :image-size="80"
              />
            </div>
          </el-card>
        </div>

        <!-- 学院月份指标卡片（点击月份柱子后显示）
             2026-11-27：同「指标完成情况」卡，未选月份时整卡不渲染 -->
        <div
          v-if="isCollegeDrillDown"
          class="indicator-col"
          :class="{ visible: showCollegeMonthIndicatorCard }"
        >
          <div class="indicator-card-wrapper">
            <el-card
              v-if="selectedMonthInCollegeDrillDown !== null"
              shadow="hover"
              class="chart-card glass-card indicator-status-card"
            >
              <template #header>
                <div class="card-header benchmark-header">
                  <div class="header-left">
                    <div style="display: flex; align-items: center; gap: 4px">
                      <span class="card-title benchmark-title">
                        {{ drilledCollege }} - {{ selectedMonthInCollegeDrillDown }}月指标
                        <span class="title-tag-italic">DETAIL</span>
                      </span>
                      <el-tooltip
                        content="展示选中学院在该月份的各项指标及其完成状态"
                        placement="top"
                        effect="light"
                      >
                        <el-icon class="help-icon"><QuestionFilled /></el-icon>
                      </el-tooltip>
                    </div>
                  </div>
                  <div class="header-right">
                    <el-button
                      link
                      type="primary"
                      size="small"
                      @click="handleCloseCollegeMonthIndicatorCard"
                    >
                      <el-icon><Close /></el-icon>
                      关闭
                    </el-button>
                  </div>
                </div>
              </template>
              <div class="indicator-status-list">
                <!-- 状态统计摘要（2026-11-29 拆分：学院明细卡的筛选独立于部门下钻 STATUS 卡，
                     上面选了滞后不再影响这里——用户实测串扰回归） -->
                <div v-if="collegeMonthIndicators.length > 0" class="status-summary">
                  <span
                    class="status-summary-item ahead"
                    :class="{ active: collegeDrillStatusFilter === 'ahead' }"
                    @click="handleCollegeStatusFilterClick('ahead')"
                  >
                    <span class="status-dot"></span>超前 {{ collegeMonthIndicatorStats.ahead }}
                  </span>
                  <span
                    class="status-summary-item normal"
                    :class="{ active: collegeDrillStatusFilter === 'normal' }"
                    @click="handleCollegeStatusFilterClick('normal')"
                  >
                    <span class="status-dot"></span>正常 {{ collegeMonthIndicatorStats.normal }}
                  </span>
                  <span
                    class="status-summary-item delayed"
                    :class="{ active: collegeDrillStatusFilter === 'delayed' }"
                    @click="handleCollegeStatusFilterClick('delayed')"
                  >
                    <span class="status-dot"></span>滞后
                    {{ collegeMonthIndicatorStats.warning + collegeMonthIndicatorStats.delayed }}
                  </span>
                </div>
                <div v-if="collegeMonthIndicators.length === 0" class="empty-indicator-list">
                  <el-empty description="该月份暂无指标数据" :image-size="80" />
                </div>
                <div
                  v-else-if="filteredCollegeMonthIndicators.length === 0"
                  class="empty-indicator-list"
                >
                  <el-empty description="没有符合筛选条件的指标" :image-size="80" />
                </div>
                <div v-else class="indicator-scroll-container">
                  <el-popover
                    v-for="indicator in filteredCollegeMonthIndicators"
                    :key="indicator.id"
                    placement="left"
                    :width="320"
                    trigger="hover"
                    popper-class="indicator-detail-popover"
                  >
                    <template #reference>
                      <div
                        class="indicator-status-item indicator-status-item--clickable"
                        :class="getStatusClass(indicator.status)"
                        role="button"
                        tabindex="0"
                        @click="handleIndicatorRowClick(indicator)"
                        @keydown.enter="handleIndicatorRowClick(indicator)"
                      >
                        <div class="indicator-info">
                          <div class="indicator-name" :title="indicator.name">
                            {{ indicator.name }}
                          </div>
                          <div class="indicator-meta">
                            <span
                              class="indicator-type-tag"
                              :class="
                                indicator.type1 === '定性'
                                  ? 'type-qualitative'
                                  : 'type-quantitative'
                              "
                              >{{ indicator.type1 }}</span
                            >
                            <!-- 2026-12-08 需求6：来源（归口）职能部门标签，只显示部门名 -->
                            <span
                              v-if="indicator.functionalOrgName"
                              class="indicator-source-tag"
                              :title="`来源部门：${indicator.functionalOrgName}`"
                              >{{ indicator.functionalOrgName }}</span
                            >
                          </div>
                        </div>
                        <div
                          class="indicator-status-badge"
                          :class="getStatusClass(indicator.status)"
                        >
                          {{ getStatusText(indicator.status) }}
                          <!-- 2026-11-27 学院下钻同款：预警快照降级为辅助小标（不改变行状态） -->
                          <span
                            v-if="indicator.alertHint"
                            class="alert-hint-tag"
                            title="该指标仍有未关闭的数据库预警"
                            >预警</span
                          >
                        </div>
                      </div>
                    </template>
                    <div class="indicator-detail-content">
                      <h4 class="detail-title">{{ indicator.name }}</h4>
                      <div class="detail-row">
                        <span class="detail-label">指标类型</span>
                        <span class="detail-value">{{ indicator.type1 }}</span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">权重</span>
                        <span class="detail-value">{{ indicator.weight }}</span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">来源部门</span>
                        <span class="detail-value">{{ indicator.ownerDept }}</span>
                      </div>
                      <!-- 2026-12-08 需求2：行级填报内容与自评/鉴定等级（来自 indicator-levels） -->
                      <div class="detail-row">
                        <span class="detail-label">进度填报内容</span>
                        <span class="detail-value report-description">{{
                          indicator.description || '未填报'
                        }}</span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">填报附件</span>
                        <span class="detail-value report-attachments">
                          <template v-if="indicator.attachments?.length">
                            <a
                              v-for="file in indicator.attachments"
                              :key="file.url"
                              :href="file.url"
                              target="_blank"
                              rel="noopener"
                              >{{ file.name }}</a
                            >
                          </template>
                          <span v-else class="detail-placeholder">未上传</span>
                        </span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">自评等级</span>
                        <span class="detail-value">{{
                          ratingLevelText(indicator.selfRating)
                        }}</span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">鉴定等级</span>
                        <span class="detail-value">{{
                          ratingLevelText(indicator.appraisalLevel)
                        }}</span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">完成状态</span>
                        <span class="detail-value">
                          <span class="status-tag" :class="getStatusClass(indicator.status)">
                            {{ getStatusText(indicator.status) }}
                          </span>
                        </span>
                      </div>
                      <div class="detail-row">
                        <span class="detail-label">统计月份</span>
                        <span class="detail-value">{{ selectedMonthInCollegeDrillDown }}月</span>
                      </div>
                    </div>
                  </el-popover>
                </div>
              </div>
            </el-card>
          </div>
        </div>
      </div>

      <!-- 分院排名看板（战略发展部 + 职能部门） -->
      <div
        v-if="currentRole !== 'secondary_college'"
        class="chart-section deep-charts college-ranking-section"
      >
        <el-col :span="24">
          <el-card shadow="hover" class="chart-card glass-card">
            <template #header>
              <div class="card-header">
                <div class="header-left">
                  <div style="display: flex; align-items: center; gap: 4px">
                    <span class="card-title">
                      分院指标完成度排名
                      <span class="title-tag-italic">RANKING</span>
                    </span>
                    <el-tooltip
                      content="展示各二级学院的指标完成度排名，完成度 = 完成率 =（超前 + 正常）/ 总计 × 100，等级只看上级鉴定"
                      placement="top"
                      effect="light"
                    >
                      <el-icon class="help-icon"><QuestionFilled /></el-icon>
                    </el-tooltip>
                  </div>
                  <span class="card-subtitle">{{ collegeRankingMonth }}月 · 按完成度排名</span>
                </div>
                <div class="header-right">
                  <div class="filter-group">
                    <!-- 月份筛选 -->
                    <div class="month-filter">
                      <span class="filter-label">月份:</span>
                      <el-select
                        v-model="collegeRankingMonth"
                        size="small"
                        class="month-select"
                        @change="handleCollegeRankingMonthChange"
                      >
                        <el-option v-for="m in 12" :key="m" :label="`${m}月`" :value="m" />
                      </el-select>
                    </div>
                  </div>
                </div>
              </div>
            </template>
            <div v-loading="collegeTrendLoading" class="college-ranking-body">
              <div
                v-show="collegeRankingHasData"
                ref="collegeRankingChartRef"
                class="college-ranking-chart"
              ></div>
              <el-empty
                v-if="!collegeRankingHasData"
                description="该月暂无学院上报数据"
                :image-size="80"
              />
            </div>
          </el-card>
        </el-col>
      </div>

      <!-- 图表区域 -->
      <el-row :gutter="16" class="chart-section">
        <!-- 异动汇总（P5） -->
        <el-col :xs="24" :md="8">
          <el-card shadow="hover" class="chart-card card-animate">
            <template #header>
              <div class="card-header">
                <span class="card-title">指标异动汇总</span>
              </div>
            </template>
            <el-empty
              v-if="(mutationSummary || []).length === 0"
              description="当前无异动中的指标"
              :image-size="60"
            />
            <ul v-else class="mutation-summary">
              <li
                v-for="item in mutationSummary || []"
                :key="item.id"
                class="mutation-summary__item"
              >
                <span class="mutation-summary__name">{{ item.indicator_desc }}</span>
                <span class="mutation-summary__time">
                  {{ item.mutation_started_at?.slice(0, 10) }} 起
                </span>
              </li>
            </ul>
          </el-card>
        </el-col>

        <!-- 进度等级分布 -->
        <el-col :xs="24" :md="8">
          <el-card shadow="hover" class="chart-card card-animate">
            <template #header>
              <div class="card-header">
                <div style="display: flex; align-items: center; gap: 4px">
                  <span class="card-title">进度等级分布</span>
                  <el-tooltip :content="helpTexts.alertDistribution" placement="top" effect="light">
                    <el-icon class="help-icon"><QuestionFilled /></el-icon>
                  </el-tooltip>
                </div>
              </div>
            </template>
            <!-- 2026-11-27（#3d）：改纯展示（移除点击筛选）；delayed 档数据源从预警口径
                 （alertIndicators.severe+moderate）改为鉴定口径 levelDistribution.delayed，与趋势图同源 -->
            <AlertDistributionChart
              :ahead="dashboardData.levelDistribution?.ahead ?? 0"
              :normal="dashboardData.levelDistribution?.normal ?? 0"
              :delayed="dashboardData.levelDistribution?.delayed ?? 0"
            />
          </el-card>
        </el-col>

        <!-- 完成率统计 -->
        <el-col :xs="24" :md="8">
          <el-card shadow="hover" class="chart-card card-animate">
            <template #header>
              <div class="card-header">
                <div style="display: flex; align-items: center; gap: 4px">
                  <span class="card-title">完成情况</span>
                  <el-tooltip :content="helpTexts.completionRate" placement="top" effect="light">
                    <el-icon class="help-icon"><QuestionFilled /></el-icon>
                  </el-tooltip>
                </div>
              </div>
            </template>
            <div class="completion-stats">
              <div class="completion-ring">
                <el-progress
                  type="circle"
                  :percentage="dashboardData.completionRate"
                  :width="140"
                  :stroke-width="12"
                >
                  <template #default="{ percentage }">
                    <div class="completion-text">
                      <span class="percentage">{{ percentage }}%</span>
                      <span class="label">完成率</span>
                    </div>
                  </template>
                </el-progress>
              </div>
              <div class="completion-detail">
                <div class="detail-item">
                  <span class="detail-label">总指标数</span>
                  <span class="detail-value">{{ dashboardData.totalIndicators }}</span>
                </div>
                <div class="detail-item">
                  <span class="detail-label">已完成</span>
                  <span class="detail-value success">{{ dashboardData.completedIndicators }}</span>
                </div>
                <div class="detail-item">
                  <span class="detail-label">进行中</span>
                  <span class="detail-value">{{
                    dashboardData.totalIndicators - dashboardData.completedIndicators
                  }}</span>
                </div>
              </div>
            </div>
          </el-card>
        </el-col>
      </el-row>

      <!-- 滞后任务响应清单（二级学院不显示） -->
      <el-card
        v-if="currentRole !== 'secondary_college'"
        shadow="hover"
        class="task-list-card glass-card"
      >
        <template #header>
          <div class="card-header task-card-header">
            <div class="header-left">
              <div class="header-icon danger">
                <el-icon><Warning /></el-icon>
              </div>
              <div class="header-title-group">
                <div style="display: flex; align-items: center; gap: 4px">
                  <span class="card-title task-title">TOP 滞后任务响应清单</span>
                  <el-tooltip :content="helpTexts.delayedTasks" placement="top" effect="light">
                    <el-icon class="help-icon"><QuestionFilled /></el-icon>
                  </el-tooltip>
                </div>
                <span class="card-subtitle">HIGH PRIORITY PENDING ACTIONS</span>
              </div>
            </div>
            <!-- 2026-12-08（需求5）：原「VIEW ALL ISSUES →」死按钮（无 @click）改造为
                 一键全部催办：顺序循环单条催办接口，进度在按钮文案上反馈
                 （催办中 3/12），循环期间 loading + 禁用防双击；结果聚合见
                 useDashboardView handleUrgeAll（409/403 计跳过，最终汇总提示）。
                 2026-12-11（催办只读隐藏）：看板是纯查看页，催办是写操作入口，
                 超管只读查看者直接隐藏该按钮（滞后清单表格保留只读浏览）。 -->
            <el-button
              v-if="!superadminReadOnly"
              type="danger"
              size="small"
              class="urge-all-btn"
              :loading="urgeAllLoading"
              :disabled="urgeAllLoading"
              @click="handleUrgeAll"
            >
              {{ urgeAllLoading ? urgeAllProgress : '一键全部催办' }}
            </el-button>
          </div>
        </template>
        <!-- 2026-12-08（需求5）：滞后清单放开 TOP5 截断后全量展示，
             超出 360px 由表格自身滚动（max-height 让滚动条自然出现） -->
        <el-table
          v-loading="delayedTasksLoading"
          :data="delayedTasks"
          style="width: 100%"
          max-height="360"
          :show-header="true"
          class="task-table"
        >
          <el-table-column label="战略任务内容" min-width="240">
            <template #default="{ row }">
              <div class="task-name-primary">{{ row.name }}</div>
              <div class="task-ref-id">REF_ID: {{ row.id }}</div>
            </template>
          </el-table-column>
          <el-table-column label="责任学院" width="140" align="center">
            <template #default="{ row }">
              <span class="dept-badge">{{ row.dept }}</span>
            </template>
          </el-table-column>
          <el-table-column label="鉴定情况" width="170" align="center">
            <template #default="{ row }">
              <el-tag type="danger" size="small">{{ row.levelText }}</el-tag>
              <div class="task-ref-id">
                自评 {{ row.selfRating || '未评定' }} · 鉴定 {{ row.appraisalLevel || '未评定' }}
              </div>
            </template>
          </el-table-column>
          <el-table-column label="闭环管理" width="130" align="center">
            <template #default="{ row }">
              <button
                class="urge-btn"
                :class="{ disabled: row.reminded || row.reminding }"
                :disabled="row.reminded || row.reminding"
                @click="handleUrge(row)"
              >
                {{ row.reminding ? '发送中...' : row.reminded ? '已催办' : '一键催办' }}
              </button>
            </template>
          </el-table-column>
        </el-table>
        <el-empty v-if="delayedTasks.length === 0" description="暂无滞后任务，执行状态良好！" />
      </el-card>

      <!-- 三级联动图表区域 -->

      <!-- 战略发展部 - 组织级视图 -->
      <!-- 2026-11-17 修复（领导催办）：流转图点击下钻后整卡被 v-if 隐藏、只能靠面包屑复原——
           改为下钻后卡片常驻 + 卡头「返回全校视图」按钮（不再藏进面包屑） -->
      <template v-if="currentRole === 'strategic_dept'">
        <el-row :gutter="16" style="margin-top: 16px">
          <!-- 全校任务流转图 -->
          <el-col :span="24">
            <el-card shadow="hover" class="chart-card card-animate">
              <template #header>
                <div class="card-header">
                  <div style="display: flex; align-items: center; gap: 4px">
                    <span class="card-title">全校任务流转图</span>
                    <el-tooltip
                      content="显示战略处到职能部门到学院的任务分发情况，点击节点可下钻"
                      placement="top"
                      effect="light"
                    >
                      <el-icon class="help-icon"><QuestionFilled /></el-icon>
                    </el-tooltip>
                  </div>
                  <el-button
                    v-if="dashboardStore.currentOrgLevel !== 'strategy'"
                    type="primary"
                    size="small"
                    @click="handleBreadcrumbNavigate(0)"
                  >
                    返回全校视图
                  </el-button>
                </div>
              </template>
              <TaskSankeyChart
                :data="dashboardStore.sankeyData"
                title=""
                @node-click="handleSankeyNodeClick"
                @link-click="handleSankeyLinkClick"
              />
            </el-card>
          </el-col>
        </el-row>
      </template>

      <!-- 职能部门视图 -->
      <template v-if="currentRole === 'functional_dept'">
        <el-row :gutter="16" style="margin-top: 16px">
          <!-- 本部门任务下发流向 -->
          <el-col :span="24">
            <el-card shadow="hover" class="chart-card card-animate">
              <template #header>
                <div class="card-header">
                  <div style="display: flex; align-items: center; gap: 4px">
                    <span class="card-title">本部门任务下发流向</span>
                    <el-tooltip
                      content="显示本部门向各学院分发的任务情况，双击对应看板进入对应视图"
                      placement="top"
                      effect="light"
                    >
                      <el-icon class="help-icon"><QuestionFilled /></el-icon>
                    </el-tooltip>
                  </div>
                </div>
              </template>
              <TaskSankeyChart
                :data="dashboardStore.sankeyData"
                title=""
                @node-click="handleSankeyNodeClick"
              />
            </el-card>
          </el-col>
        </el-row>
      </template>

      <!-- 二级学院视图 -->
      <template v-if="currentRole === 'secondary_college'">
        <el-row :gutter="16" style="margin-top: 16px">
          <!-- 任务来源分布 -->
          <el-col :xs="24" :md="10">
            <el-card shadow="hover" class="chart-card card-animate">
              <template #header>
                <div class="card-header">
                  <div style="display: flex; align-items: center; gap: 4px">
                    <span class="card-title">任务来源分布</span>
                    <el-tooltip
                      content="显示本学院承接的任务来自哪些职能部门，点击可筛选"
                      placement="top"
                      effect="light"
                    >
                      <el-icon class="help-icon"><QuestionFilled /></el-icon>
                    </el-tooltip>
                  </div>
                </div>
              </template>
              <SourcePieChart
                :data="dashboardStore.taskSourceDistribution"
                title=""
                @click="handleSourceClick"
              />
            </el-card>
          </el-col>

          <!-- 指标承接汇总（2026-11-27 学院视角改造：按归口部门显示本院指标数+等级占比） -->
          <el-col :xs="24" :md="14">
            <el-card shadow="hover" class="chart-card card-animate">
              <template #header>
                <div class="card-header">
                  <div style="display: flex; align-items: center; gap: 4px">
                    <span class="card-title">指标承接汇总</span>
                    <el-tooltip
                      content="本院承接的各归口部门指标分布"
                      placement="top"
                      effect="light"
                    >
                      <el-icon class="help-icon"><QuestionFilled /></el-icon>
                    </el-tooltip>
                  </div>
                </div>
              </template>
              <div v-if="collegeIndicatorSummary.length === 0" class="empty-indicator-list">
                <el-empty description="暂无本院指标鉴定数据" :image-size="80" />
              </div>
              <div v-else class="college-summary-list">
                <!-- 2026-12-14（看板视角收口）：学院视角的行来自 indicator-levels 归口聚合，
                     orgId 可为 null（行只带归口部门名），key 改用部门名 -->
                <div
                  v-for="dept in collegeIndicatorSummary"
                  :key="dept.orgName"
                  class="college-summary-row"
                >
                  <span class="college-summary-name" :title="dept.orgName">{{ dept.orgName }}</span>
                  <span class="college-summary-total">{{ dept.total }} 项指标</span>
                  <span class="college-summary-levels">
                    <template v-if="dept.total > 0">
                      <span v-if="dept.ahead > 0" class="level-chip level-chip--ahead"
                        >超前×{{ dept.ahead }}</span
                      >
                      <span v-if="dept.normal > 0" class="level-chip level-chip--normal"
                        >正常×{{ dept.normal }}</span
                      >
                      <span v-if="dept.delayed > 0" class="level-chip level-chip--delayed"
                        >滞后×{{ dept.delayed }}</span
                      >
                    </template>
                    <span v-else class="level-chip level-chip--empty">暂无鉴定数据</span>
                  </span>
                </div>
              </div>
            </el-card>
          </el-col>
        </el-row>
      </template> </template
    ><!-- 结束 v-else 正常数据展示 -->
  </div>
  <!-- A5 点行下钻：指标完整详情对话框 -->
  <ElDialog
    :model-value="selectedIndicatorDetail !== null"
    :title="selectedIndicatorDetail?.dashboard?.name || '指标详情'"
    width="480px"
    append-to-body
    @update:model-value="handleCloseIndicatorDetail"
  >
    <div v-if="selectedIndicatorDetail?.dashboard" class="indicator-full-detail">
      <div class="detail-row">
        <span class="detail-label">指标类型</span>
        <span class="detail-value">{{ selectedIndicatorDetail.dashboard.type1 }}</span>
      </div>
      <div class="detail-row">
        <span class="detail-label">权重</span>
        <span class="detail-value">{{ selectedIndicatorDetail.dashboard.weight }}</span>
      </div>
      <div class="detail-row">
        <span class="detail-label">责任部门</span>
        <span class="detail-value">{{ selectedIndicatorDetail.dashboard.responsibleDept }}</span>
      </div>
      <div class="detail-row">
        <span class="detail-label">所属战略任务</span>
        <span class="detail-value">{{
          selectedIndicatorDetail.dashboard.taskContent || '未关联'
        }}</span>
      </div>
      <!-- 2026-12-08 需求2：行级填报内容与自评/鉴定等级（与悬浮卡同源） -->
      <div class="detail-row">
        <span class="detail-label">进度填报内容</span>
        <span class="detail-value report-description">{{
          selectedIndicatorDetail.dashboard.description || '未填报'
        }}</span>
      </div>
      <div class="detail-row">
        <span class="detail-label">填报附件</span>
        <span class="detail-value report-attachments">
          <template v-if="selectedIndicatorDetail.dashboard.attachments?.length">
            <a
              v-for="file in selectedIndicatorDetail.dashboard.attachments"
              :key="file.url"
              :href="file.url"
              target="_blank"
              rel="noopener"
              >{{ file.name }}</a
            >
          </template>
          <span v-else class="detail-placeholder">未上传</span>
        </span>
      </div>
      <div class="detail-row">
        <span class="detail-label">自评等级</span>
        <span class="detail-value">{{
          ratingLevelText(selectedIndicatorDetail.dashboard.selfRating)
        }}</span>
      </div>
      <div class="detail-row">
        <span class="detail-label">鉴定等级</span>
        <span class="detail-value">{{
          ratingLevelText(selectedIndicatorDetail.dashboard.appraisalLevel)
        }}</span>
      </div>
      <div class="detail-row">
        <span class="detail-label">完成状态</span>
        <span class="detail-value">
          <span
            class="status-tag"
            :class="getStatusClass(selectedIndicatorDetail.dashboard.status)"
          >
            {{ getStatusText(selectedIndicatorDetail.dashboard.status) }}
          </span>
        </span>
      </div>
    </div>
    <template #footer>
      <ElButton @click="handleCloseIndicatorDetail">关闭</ElButton>
    </template>
  </ElDialog>
</template>

<style scoped src="./DashboardView.css">
.level-distribution {
  display: flex;
  justify-content: space-around;
  align-items: center;
  padding: 12px 0;
}
.level-distribution__item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
.level-distribution__num {
  font-size: 28px;
  font-weight: 600;
}
.level-distribution__item--ahead .level-distribution__num {
  color: #67c23a;
}
.level-distribution__item--normal .level-distribution__num {
  color: #409eff;
}
.level-distribution__item--delayed .level-distribution__num {
  color: #e6a23c;
}
.level-distribution__label {
  font-size: 13px;
  color: #606266;
}

.mutation-summary {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 180px;
  overflow: auto;
}
.mutation-summary__item {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px dashed #ebeef5;
  font-size: 13px;
}
.mutation-summary__time {
  color: #909399;
  white-space: nowrap;
}
</style>
