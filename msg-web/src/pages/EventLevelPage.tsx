import { EmptyState } from "@/components/ui/primitives";
import { Typography } from "@/components/ui/compat";
import { useState } from "react";
import type { Row } from "../api/types";
import EntityPage from "./EntityPage";
import { entityOf, eventLevelGroup } from "../entities";

const eventLevelConfig = entityOf("event-level")!;

export default function EventLevelPage() {
  const [selectedGroup, setSelectedGroup] = useState<Row | null>(null);
  return (
    <div className="msg-level-page">
      <section className="msg-level-group-panel" aria-label="分级体系">
        <EntityPage
          config={eventLevelGroup}
          sectionTitle="分级体系"
          selectable={{ selectedId: selectedGroup ? String(selectedGroup.id) : undefined, onSelect: setSelectedGroup }}
        />
      </section>
      <section className="msg-level-values-panel" aria-label="事件级别">
        {selectedGroup ? (
          <EntityPage
            key={String(selectedGroup.id)}
            config={eventLevelConfig}
            fixedFilters={{ levelGroupId: String(selectedGroup.id) }}
            sectionTitle={
              <span>
                {String(selectedGroup.name || selectedGroup.code)}
                <Typography.Text type="secondary" style={{ fontSize: 12, fontWeight: "normal", marginInlineStart: 8 }}>
                  级别值越小越严重
                </Typography.Text>
              </span>
            }
          />
        ) : (
          <EmptyState title="请先在上方选择一个分级体系" />
        )}
      </section>
    </div>
  );
}
