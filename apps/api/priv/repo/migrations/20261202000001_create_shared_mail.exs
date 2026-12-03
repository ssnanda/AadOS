defmodule AadOS.Api.Repo.Migrations.CreateSharedMail do
  use Ecto.Migration

  # Additive only. Stored copy of the Zoho shared mailboxes (list data, tags, assignees; not bodies), kept current by the
  # web app (apps/web/src/lib/server/shared-sync.ts). Zoho stays the source of truth: emptying these tables only makes the
  # next sync load everything again. Times are epoch milliseconds.
  def change do
    create table(:shared_boxes, primary_key: false) do
      add :account_id, :text, primary_key: true
      add :address, :text, primary_key: true
      add :name, :text, null: false, default: ""
      add :tags, :jsonb, null: false, default: fragment("'[]'::jsonb")
      add :members, :jsonb, null: false, default: fragment("'[]'::jsonb")
      add :people, :jsonb, null: false, default: fragment("'{}'::jsonb")
      # Zoho's own counts at the last sync: a difference means something changed there.
      add :total, :integer, null: false, default: -1
      add :unread, :integer, null: false, default: -1
      add :listed_at, :bigint, null: false, default: 0
      add :synced_at, :bigint, null: false, default: 0
      add :tags_at, :bigint, null: false, default: 0
      # History walk: position (null = not walking), when it began, when one last finished.
      add :walk_start, :integer
      add :walk_began, :bigint, null: false, default: 0
      add :walked_at, :bigint, null: false, default: 0
      add :error, :text, null: false, default: ""
    end

    create table(:shared_messages, primary_key: false) do
      add :account_id, :text, primary_key: true
      add :address, :text, primary_key: true
      add :message_id, :text, primary_key: true
      add :received_at, :bigint, null: false, default: 0
      add :unread, :boolean, null: false, default: false
      add :subject, :text, null: false, default: ""
      add :sender, :text, null: false, default: ""
      add :recipients, :text, null: false, default: ""
      add :summary, :text, null: false, default: ""
      add :attachments, :boolean, null: false, default: false
      add :threads, :integer, null: false, default: 0
      add :tags, {:array, :text}, null: false, default: []
      add :assignees, {:array, :text}, null: false, default: []
      # Deleted in AadOS; hidden until Zoho's lists stop returning it.
      add :gone, :boolean, null: false, default: false
      # changed_at: last change made in AadOS (a sync that started earlier must not undo it). seen_at: last seen in Zoho.
      add :changed_at, :bigint, null: false, default: 0
      add :seen_at, :bigint, null: false, default: 0
    end

    create index(:shared_messages, [:received_at])
    create index(:shared_messages, [:account_id, :address], where: "unread", name: :shared_messages_unread_idx)
  end
end
