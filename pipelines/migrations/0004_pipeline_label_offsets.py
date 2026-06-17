from django.db import migrations,models
class Migration(migrations.Migration):
 dependencies=[('pipelines','0002_mapstyleconfig')]
 operations=[migrations.AddField(model_name='pipeline',name='label_offset_x',field=models.IntegerField(default=0)),
 migrations.AddField(model_name='pipeline',name='label_offset_y',field=models.IntegerField(default=0))]
