defmodule AadOS.Api.Repo.Migrations.AddSharedStatusSeen do
  use Ecto.Migration

  # The email has had a Shop status tag: the JUNK job leaves it alone from then on.
  def change do
    alter table(:shared_messages) do
      add :status_seen, :boolean, null: false, default: false
    end
  end
end
