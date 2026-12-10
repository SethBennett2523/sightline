{
  description = "Sightline: RF line-of-sight, Fresnel clearance, bearings and antenna aiming planner (OpenStreetMap + open terrain data)";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAll (pkgs: rec {
        # The static web app on its own, e.g. for services.nginx or any static host.
        web = pkgs.runCommand "sightline-web-0.1.0" { } ''
          mkdir -p $out/share/sightline
          cp -r ${./web}/. $out/share/sightline/
        '';
        # `sightline [port]` serves the app on localhost and prints the address.
        default = pkgs.writeShellApplication {
          name = "sightline";
          runtimeInputs = [ pkgs.python3 ];
          text = ''
            port="''${1:-8765}"
            echo "Sightline: http://127.0.0.1:$port/"
            exec python3 -m http.server "$port" --bind 127.0.0.1 --directory ${web}/share/sightline
          '';
        };
      });

      nixosModules.default = import ./nix/module.nix self;
      nixosModules.sightline = self.nixosModules.default;

      apps = forAll (pkgs: {
        default = { type = "app"; program = "${self.packages.${pkgs.system}.default}/bin/sightline"; };
      });

      checks = forAll (pkgs: {
        # Evaluates a small NixOS system with the module, builds its nginx config (nixpkgs checks it with gixy)
        # and checks the site root and security headers are in it.
        nixos-module =
          let
            sys = nixpkgs.lib.nixosSystem {
              system = pkgs.stdenv.hostPlatform.system;
              modules = [
                self.nixosModules.default
                {
                  services.sightline = { enable = true; domain = "sightline.test"; enableACME = false; };
                  boot.loader.grub.enable = false;
                  fileSystems."/" = { device = "none"; fsType = "tmpfs"; };
                  system.stateVersion = "25.11";
                }
              ];
            };
            execStart = sys.config.systemd.services.nginx.serviceConfig.ExecStart;
          in
          pkgs.runCommand "sightline-nixos-module-check" { } ''
            conf=$(echo '${execStart}' | grep -o '/nix/store/[^ ]*nginx.conf' | head -1)
            echo "nginx config: $conf"
            grep -q 'server_name sightline.test' "$conf"
            grep -q '${self.packages.${pkgs.stdenv.hostPlatform.system}.web}/share/sightline' "$conf"
            grep -q 'Content-Security-Policy' "$conf"
            touch $out
          '';
        tests = pkgs.runCommand "sightline-tests" { nativeBuildInputs = [ pkgs.nodejs ]; } ''
          cp -r ${./.}/. src && chmod -R u+w src && cd src
          node --test tests/*.test.js
          touch $out
        '';
      });

      devShells = forAll (pkgs: {
        default = pkgs.mkShell { packages = [ pkgs.nodejs pkgs.python3 ]; };
      });
    };
}
