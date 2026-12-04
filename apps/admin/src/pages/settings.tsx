import { useParams } from 'react-router';
import { PageHeader } from '@/components/ui';
import { BusinessTab } from '@/features/settings/business-tab';
import { CatalogTab } from '@/features/settings/catalog-tab';
import { GuideTab } from '@/features/settings/guide-tab';
import { LedgerTab } from '@/features/settings/ledger-tab';
import { ProfileTab } from '@/features/settings/profile-tab';
import { ReasonsTab } from '@/features/settings/reasons-tab';
import { RulesTab } from '@/features/settings/rules-tab';
import { SettingsNav, useAnchorFlash } from '@/features/settings/settings-nav';
import { UsersTab } from '@/features/settings/users-tab';
import { SETTINGS_TABS, type SettingsTab } from '@/lib/settings-index';

export function SettingsPage() {
  const params = useParams();
  const tab: SettingsTab = SETTINGS_TABS.some((t) => t.id === params.tab) ? (params.tab as SettingsTab) : 'profile';
  useAnchorFlash(tab);
  return (
    <div className="page-mid">
      <PageHeader title="הגדרות" />
      <div className="grid gap-6 md:grid-cols-[230px_1fr] md:gap-10">
        <SettingsNav tab={tab} />
        {/* Settings read as a column of rows: past ~800px a switch drifts too far from its label. */}
        <div className="min-w-0 max-w-[820px]">
          {tab === 'profile' && <ProfileTab />}
          {tab === 'business' && <BusinessTab />}
          {tab === 'rules' && <RulesTab />}
          {tab === 'catalog' && <CatalogTab />}
          {tab === 'reasons' && <ReasonsTab />}
          {tab === 'users' && <UsersTab />}
          {tab === 'ledger' && <LedgerTab />}
          {tab === 'guide' && <GuideTab />}
        </div>
      </div>
    </div>
  );
}
