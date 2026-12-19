import os
import sys

from django.core.management import execute_from_command_line

if __name__ == "__main__":
    os.umask(0o077)
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "hub.settings")
    if len(sys.argv) == 1:
        import django
        from django.core.management import call_command

        django.setup()
        call_command("migrate", interactive=False, verbosity=0)
        print("Открой http://127.0.0.1:8765/")
        call_command("runserver", "127.0.0.1:8765", use_reloader=False)
    else:
        execute_from_command_line(sys.argv)
