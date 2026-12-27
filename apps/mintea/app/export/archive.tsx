import { Text, View } from 'react-native';

import { ArchiveExport } from '../../components/export/ArchiveExport';
import { RequireAuth } from '../../components/RequireAuth';
import { Card, ModalHeader, Screen } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { canSaveFiles } from '../../lib/saveFile';
import { useDismiss } from '../../lib/useDismiss';

function ArchiveRoute() {
  const dismiss = useDismiss('/export');
  const { session } = useAuth();
  return (
    <Screen scroll maxWidth="5xl" header={<ModalHeader title="Data archive" onClose={dismiss} />}>
      <View className="gap-4 px-4 pb-8 pt-5 md:px-7">
        {canSaveFiles && session ? <ArchiveExport key={session.user.id} readerId={session.user.id} /> : (
          <Card className="gap-2 p-5">
            <Text accessibilityRole="header" aria-level={2} className="text-lg font-semibold text-ink-900 dark:text-ink-50">Open Mintea on the web</Text>
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">Data archive downloads are available in the web app.</Text>
          </Card>
        )}
      </View>
    </Screen>
  );
}

export default function Archive() {
  return <RequireAuth><ArchiveRoute /></RequireAuth>;
}
