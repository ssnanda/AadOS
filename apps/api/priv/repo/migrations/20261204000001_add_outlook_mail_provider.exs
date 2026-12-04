defmodule AadOS.Api.Repo.Migrations.AddOutlookMailProvider do
  use Ecto.Migration

  def up do
    drop constraint(:mail_accounts, :provider_known)
    create constraint(:mail_accounts, :provider_known, check: "provider in ('gmail','zoho','outlook')")
  end

  def down do
    drop constraint(:mail_accounts, :provider_known)
    create constraint(:mail_accounts, :provider_known, check: "provider in ('gmail','zoho')")
  end
end
