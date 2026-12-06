FROM mcr.microsoft.com/dotnet/sdk:10.0.404@sha256:e600690b3dd04c6385c8e9803c80e082a1bf683aaf632d1eadfd9776a617f2b4 AS build
WORKDIR /source
COPY global.json ./
COPY Workshop.Api/Workshop.Api.csproj Workshop.Api/packages.lock.json ./Workshop.Api/
RUN dotnet restore Workshop.Api --locked-mode
COPY Workshop.Api/ ./Workshop.Api/
RUN dotnet publish Workshop.Api --no-restore -c Release -o /app

FROM mcr.microsoft.com/dotnet/aspnet:10.0.15@sha256:19463e56e0c27de97f67014b6aa594c5a36878a8420578477d810cf001753c44
WORKDIR /app
COPY --from=build /app/ ./
USER $APP_UID
ENTRYPOINT ["dotnet", "Workshop.Api.dll"]
