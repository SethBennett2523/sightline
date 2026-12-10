# NixOS module: serve Sightline as a static site with nginx.
#
#   imports = [ sightline.nixosModules.default ];
#   services.sightline = { enable = true; domain = "sightline.example.org"; };
#   security.acme = { acceptTerms = true; defaults.email = "you@example.org"; };  # needed when enableACME = true
self:
{ config, lib, pkgs, ... }:
let
  cfg = config.services.sightline;
  # The page only talks to these hosts. Style attributes are needed for Leaflet's map markers.
  csp = lib.concatStringsSep "; " [
    "default-src 'self'"
    "script-src 'self'"
    "style-src 'self' 'unsafe-inline'"
    "img-src 'self' data: blob: ${lib.concatStringsSep " " cfg.mapTileHosts}"
    "connect-src 'self' ${lib.concatStringsSep " " cfg.dataHosts}"
    "frame-ancestors 'none'"
    "base-uri 'none'"
    "form-action 'none'"
  ];
in
{
  options.services.sightline = {
    enable = lib.mkEnableOption "the Sightline RF line-of-sight planner website";

    package = lib.mkOption {
      type = lib.types.package;
      default = self.packages.${pkgs.stdenv.hostPlatform.system}.web;
      defaultText = lib.literalExpression "sightline.packages.\${system}.web";
      description = "Package with the static site in share/sightline.";
    };

    domain = lib.mkOption {
      type = lib.types.str;
      example = "sightline.example.org";
      description = "Host name nginx serves the site on.";
    };

    enableACME = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "Get a Let's Encrypt certificate and redirect HTTP to HTTPS. Needs security.acme.acceptTerms and an email.";
    };

    openFirewall = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "Open TCP 80 and 443.";
    };

    mapTileHosts = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ "https://tile.openstreetmap.org" ];
      description = "Origins the map tiles come from (Content-Security-Policy img-src).";
    };

    dataHosts = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ "https://s3.amazonaws.com" "https://overpass-api.de" ];
      description = "Origins the page fetches terrain tiles and OpenStreetMap obstructions from (Content-Security-Policy connect-src).";
    };
  };

  config = lib.mkIf cfg.enable {
    services.nginx = {
      enable = true;
      recommendedGzipSettings = lib.mkDefault true;
      recommendedOptimisation = lib.mkDefault true;
      recommendedTlsSettings = lib.mkDefault true;
      virtualHosts.${cfg.domain} = {
        root = "${cfg.package}/share/sightline";
        enableACME = cfg.enableACME;
        forceSSL = cfg.enableACME;
        locations."/".extraConfig = ''
          try_files $uri $uri/ =404;
        '';
        extraConfig = ''
          add_header Content-Security-Policy "${csp}" always;
          add_header X-Content-Type-Options nosniff always;
          add_header Referrer-Policy no-referrer always;
          add_header Permissions-Policy "geolocation=(), camera=(), microphone=()" always;
        '';
      };
    };
    networking.firewall.allowedTCPPorts = lib.mkIf cfg.openFirewall [ 80 443 ];
  };
}
