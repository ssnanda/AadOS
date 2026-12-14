defmodule AadOS.Api.Repo.Migrations.CreateReceiptCorrections do
  use Ecto.Migration

  def change do
    create table(:receipt_corrections) do
      add :account_id, :text, null: false
      add :address, :text, null: false
      add :scope_key, :text, null: false
      add :total, :text, null: false
      add :report_id, :uuid, null: false
      add :report, :text, null: false
      add :exported, :boolean, default: false, null: false
    end

    create unique_index(:receipt_corrections, [:report_id])
    create index(:receipt_corrections, [:scope_key, :id])
    create index(:receipt_corrections, [:account_id, :address, :exported])
  end
end
