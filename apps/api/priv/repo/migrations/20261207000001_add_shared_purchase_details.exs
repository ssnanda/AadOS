defmodule AadOS.Api.Repo.Migrations.AddSharedPurchaseDetails do
  use Ecto.Migration

  def change do
    alter table(:shared_messages) do
      add :purchase_details, :jsonb, null: false, default: fragment("'{}'::jsonb")
      add :purchase_parsed_at, :bigint, null: false, default: 0
    end

    create index(:shared_messages, [:account_id, :address, :purchase_parsed_at],
             name: :shared_messages_purchase_parse_idx
           )
  end
end
